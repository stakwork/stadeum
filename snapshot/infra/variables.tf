variable "tenant" {
  description = "Tenant identifier used in S3 key layout snapshots/<tenant>/<provider>/<timestamp>.json.gz"
  type        = string
  default     = "stakwork"
}

variable "org_id" {
  description = "AWS Organizations ID (o-xxxxxxxxxx) used to lock down bucket, KMS, and role trust policies."
  type        = string
}

variable "stadeum_dev_ip" {
  description = "Public IP of stadeum-dev explicitly denied on S3, KMS, and aws-advisor-read trust policies."
  type        = string
  default     = "34.228.120.166"
}

variable "aggregator_name" {
  description = "AWS Config configuration aggregator name."
  type        = string
  default     = "stakwork"
}

variable "active_regions" {
  description = "Active AWS regions collected in Phase 1."
  type        = list(string)
  default     = ["us-east-1", "us-east-2"]
}

variable "bucket_name" {
  description = "Globally unique name for the Object-Locked SSE-KMS snapshot S3 bucket."
  type        = string
}

variable "retention_days" {
  description = "S3 Object Lock default retention period in days."
  type        = number
  default     = 180
}

variable "object_lock_mode" {
  description = "S3 Object Lock retention mode (COMPLIANCE or GOVERNANCE)."
  type        = string
  default     = "COMPLIANCE"

  validation {
    condition     = contains(["COMPLIANCE", "GOVERNANCE"], var.object_lock_mode)
    error_message = "object_lock_mode must be COMPLIANCE or GOVERNANCE."
  }
}

variable "schedule_expression" {
  description = "EventBridge schedule expression for periodic snapshots."
  type        = string
  default     = "rate(6 hours)"
}

variable "advisor_role_name" {
  description = "Name of the slimmed read-only IAM role assumed by the snapshot Lambda."
  type        = string
  default     = "aws-advisor-read"
}

variable "lambda_name" {
  description = "Name of the non-VPC snapshot Lambda function."
  type        = string
  default     = "stadeum-cloud-snapshot"
}

variable "lambda_zip_path" {
  description = "Path to the built snapshot Lambda deployment archive."
  type        = string
  default     = "../dist/snapshot-lambda.zip"
}

variable "lambda_zip_sha256" {
  description = "Pinned base64-encoded SHA-256 checksum of the Lambda deployment archive."
  type        = string
}

variable "target_accounts_json" {
  description = "JSON array of { accountId, roleArn, externalId? } targets collected via cross-account STS AssumeRole from the Lambda."
  type        = string
}
