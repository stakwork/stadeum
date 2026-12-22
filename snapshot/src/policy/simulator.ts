export interface PolicyStatement {
  Sid?: string;
  Effect: "Allow" | "Deny";
  Principal?: "*" | { AWS?: string | string[]; Service?: string | string[] };
  Action?: string | string[];
  NotAction?: string | string[];
  Resource?: string | string[];
  Condition?: Record<string, Record<string, string | boolean | Array<string | boolean>>>;
}

export interface PolicyDocument {
  Version: string;
  Statement: PolicyStatement[];
}

export interface SimulationRequest {
  principalArn: string;
  action: string;
  resource: string;
  context?: Record<string, string | boolean | undefined>;
}

export interface SimulationResult {
  decision: "allowed" | "explicitDeny" | "implicitDeny";
  matchedAllowSids: string[];
  matchedDenySids: string[];
}

/**
 * Renders Terraform-style `${key}` placeholders in a policy JSON template.
 */
export function renderPolicyTemplate(
  templateJson: string,
  vars: Record<string, string>,
): PolicyDocument {
  const rendered = templateJson.replace(/\$\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
    if (!(key in vars)) {
      throw new Error(`Missing template variable in policy: ${key}`);
    }
    return vars[key] ?? "";
  });
  return JSON.parse(rendered) as PolicyDocument;
}

function toArray<T>(val: T | T[] | undefined): T[] {
  if (val === undefined) return [];
  return Array.isArray(val) ? val : [val];
}

function wildcardToRegex(pattern: string, caseInsensitive: boolean): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, caseInsensitive ? "i" : "");
}

function matchWildcard(pattern: string, value: string, caseInsensitive = false): boolean {
  return wildcardToRegex(pattern, caseInsensitive).test(value);
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    num = (num << 8) | n;
  }
  return num >>> 0;
}

function ipInCidr(ip: string, cidr: string): boolean {
  const [net, prefixStr] = cidr.split("/");
  if (!net) return false;
  const ipInt = ipv4ToInt(ip);
  const netInt = ipv4ToInt(net);
  if (ipInt === null || netInt === null) return false;
  const prefix = prefixStr === undefined ? 32 : Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (netInt & mask);
}

function principalMatches(
  principal: PolicyStatement["Principal"],
  principalArn: string,
): boolean {
  if (principal === undefined || principal === "*") return true;
  const awsPrincipals = toArray(principal.AWS);
  if (awsPrincipals.length === 0) return false;
  return awsPrincipals.some((p) => {
    if (p === "*") return true;
    if (p === principalArn) return true;
    // Account root principal matches any principal in that account for KMS/S3 trust evaluation
    const rootMatch = /^arn:aws:iam::(\d{12}):root$/.exec(p);
    if (rootMatch && principalArn.startsWith(`arn:aws:iam::${rootMatch[1]}:`)) {
      return true;
    }
    return false;
  });
}

function actionMatches(stmt: PolicyStatement, action: string): boolean {
  if (stmt.Action !== undefined) {
    return toArray(stmt.Action).some((pattern) => matchWildcard(pattern, action, true));
  }
  if (stmt.NotAction !== undefined) {
    return !toArray(stmt.NotAction).some((pattern) => matchWildcard(pattern, action, true));
  }
  return false;
}

function resourceMatches(stmt: PolicyStatement, resource: string): boolean {
  if (stmt.Resource === undefined) return true;
  return toArray(stmt.Resource).some((pattern) => matchWildcard(pattern, resource, false));
}

function evaluateConditionOperator(
  operator: string,
  actual: string | boolean | undefined,
  expectedValues: Array<string | boolean>,
): boolean {
  switch (operator) {
    case "StringEquals":
      if (actual === undefined) return false;
      return expectedValues.some((v) => String(actual) === String(v));
    case "StringNotEquals":
      if (actual === undefined) return true;
      return expectedValues.every((v) => String(actual) !== String(v));
    case "StringLike":
      if (actual === undefined) return false;
      return expectedValues.some((v) => matchWildcard(String(v), String(actual), false));
    case "StringNotLike":
      if (actual === undefined) return true;
      return expectedValues.every((v) => !matchWildcard(String(v), String(actual), false));
    case "ArnEquals":
      if (actual === undefined) return false;
      return expectedValues.some((v) => String(actual) === String(v));
    case "ArnNotEquals":
      if (actual === undefined) return true;
      return expectedValues.every((v) => String(actual) !== String(v));
    case "ArnLike":
      if (actual === undefined) return false;
      return expectedValues.some((v) => matchWildcard(String(v), String(actual), false));
    case "Bool":
      if (actual === undefined) return false;
      return expectedValues.some(
        (v) => String(actual).toLowerCase() === String(v).toLowerCase(),
      );
    case "IpAddress":
      if (actual === undefined) return false;
      return expectedValues.some((v) => ipInCidr(String(actual), String(v)));
    case "NotIpAddress":
      if (actual === undefined) return true;
      return expectedValues.every((v) => !ipInCidr(String(actual), String(v)));
    case "Null": {
      const isNull = actual === undefined;
      return expectedValues.some((v) => String(isNull) === String(v).toLowerCase());
    }
    default:
      throw new Error(`Unsupported IAM condition operator in simulator: ${operator}`);
  }
}

function conditionsMatch(
  condition: PolicyStatement["Condition"],
  context: Record<string, string | boolean | undefined>,
): boolean {
  if (!condition) return true;
  // All condition operators AND all keys within an operator must match.
  // Multiple values for a single key are OR'd (except negated operators which are AND'd).
  for (const [operator, keyMap] of Object.entries(condition)) {
    for (const [ctxKey, rawExpected] of Object.entries(keyMap)) {
      const actual = context[ctxKey];
      const expectedValues = toArray(rawExpected);
      if (!evaluateConditionOperator(operator, actual, expectedValues)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Evaluates a request against one or more IAM / resource / trust policies
 * using AWS IAM evaluation precedence: Explicit Deny > Explicit Allow > Implicit Deny.
 */
export function simulatePolicies(
  policies: readonly PolicyDocument[],
  request: SimulationRequest,
): SimulationResult {
  const ctx: Record<string, string | boolean | undefined> = {
    "aws:PrincipalArn": request.principalArn,
    ...(request.context ?? {}),
  };

  const matchedAllowSids: string[] = [];
  const matchedDenySids: string[] = [];

  for (const policy of policies) {
    for (const stmt of policy.Statement) {
      if (!principalMatches(stmt.Principal, request.principalArn)) continue;
      if (!actionMatches(stmt, request.action)) continue;
      if (!resourceMatches(stmt, request.resource)) continue;
      if (!conditionsMatch(stmt.Condition, ctx)) continue;

      const sid = stmt.Sid ?? "<unnamed>";
      if (stmt.Effect === "Deny") {
        matchedDenySids.push(sid);
      } else if (stmt.Effect === "Allow") {
        matchedAllowSids.push(sid);
      }
    }
  }

  if (matchedDenySids.length > 0) {
    return { decision: "explicitDeny", matchedAllowSids, matchedDenySids };
  }
  if (matchedAllowSids.length > 0) {
    return { decision: "allowed", matchedAllowSids, matchedDenySids };
  }
  return { decision: "implicitDeny", matchedAllowSids, matchedDenySids };
}
