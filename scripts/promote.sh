#!/usr/bin/env bash
# Moves a `stable` channel, which is what a box follows in its upkeep window:
# strut's or stadeum's to main's newest images, the Sphinx daemon's (the
# treasury) to stakwork/sphinx master's newest, sphinx-voice's or
# mothership's (the gateway) to its newest release, and a strut package's
# (stakwork/strut-canvas, stakwork/stakwork, stakwork/client) to a
# commit of its main.
# For an image it runs that repository's promote workflow (strut's
# promote-image.yml, stadeum's promote-images.yml, sphinx's
# promote-daemon.yml, sphinx-voice's and mothership's promote-image.yml),
# waits for it, and checks the tags moved.
#
#   scripts/promote.sh strut|stadeum|daemon [commit] [--dry-run]
#   scripts/promote.sh voice|mothership [version] [--dry-run]
#   scripts/promote.sh canvas|stakwork|client [commit] [--dry-run]
#
# strut, stadeum and daemon: it promotes the newest images at or before
# COMMIT (the default branch's newest without one: main, or master for
# stakwork/sphinx): each repository builds an image only when what goes into
# it changed. It looks for them along the branch's own history, each
# commit's first parent, 200 commits back, as stadeum's workflow does: a
# pull request's own commits have no image and are not counted. Without a
# commit it refuses while the branch's images are
# still being published, or when the newest publish failed: `stable` would
# move to an older image than the branch's. strut's workflow also moves
# strut-browser:stable to the Playwright version that commit pins.
#
# voice and mothership: their images are their releases'
# (sphinxlightning/sphinx-voice on Docker Hub, tagged 0.43;
# ghcr.io/stakwork/mothership, tagged v0.5.0; each built when a GitHub
# Release is published). It promotes VERSION (0.43 or v0.43), or the newest
# release, and without one refuses while that release's image is still being
# built, or when its build failed. The workflow refuses an image without
# both amd64 and arm64.
#
# canvas, stakwork and client: a package's `stable` is a git branch, which
# every box that follows the package
# (git+https://github.com/stakwork/strut-canvas@stable) reads every 10
# minutes. It moves to COMMIT (main's newest without one) once the
# repository's checks.yml passed on it, and refuses while they are still
# running or after they failed. It moves the branch itself, with your gh
# token, which needs the `workflow` scope: a workflow's own token cannot move
# a branch across a change to the repository's workflows. stakwork/stakwork
# and stakwork/client also have a promote workflow (Actions → promote) with the same rules, for
# anyone without this checkout, which says when only this can make the move.
#
# --dry-run says what would move, and stops. Needs gh (signed in, allowed to
# run the workflow), curl and jq.
set -euo pipefail

usage() {
  echo "usage: $0 strut|stadeum|daemon [commit] [--dry-run]" >&2
  echo "       $0 voice|mothership [version] [--dry-run]" >&2
  echo "       $0 canvas|stakwork|client [commit] [--dry-run]" >&2
  exit 2
}

project="" at="" dry_run=""
for arg in "$@"; do
  case "$arg" in
    -n | --dry-run) dry_run=1 ;;
    -*) usage ;;
    *)
      if [ -z "$project" ]; then project=$arg
      elif [ -z "$at" ]; then at=$arg
      else usage; fi ;;
  esac
done

case "$project" in
  strut) repo=stakwork/strut branch=main promote=promote-image.yml publish=publish-image.yml images=(strut) ;;
  stadeum) repo=stakwork/stadeum branch=main promote=promote-images.yml publish=publish-images.yml images=(stadeum-ui stadeum-ops) ;;
  daemon) repo=stakwork/sphinx branch=master promote=promote-daemon.yml publish=publish-daemon.yml images=(sphinx-daemon) ;;
  voice) repo=stakwork/sphinx-voice branch=main promote=promote-image.yml publish=docker-release.yml images=(sphinx-voice) ;;
  mothership) repo=stakwork/mothership branch=main promote=promote-image.yml publish=publish.yml images=(mothership) ;;
  canvas) repo=stakwork/strut-canvas branch=main ;;
  stakwork) repo=stakwork/stakwork branch=main ;;
  client) repo=stakwork/client branch=main ;;
  *) usage ;;
esac
# voice and mothership are promoted by release; the image of mothership's
# release keeps the tag's v (v0.5.0), sphinx-voice's drops it (0.43).
by_release="" tag_v=""
case "$project" in
  voice) by_release=1 ;;
  mothership) by_release=1 tag_v=v ;;
esac

for tool in gh curl jq; do
  command -v "$tool" > /dev/null || { echo "$tool is not installed" >&2; exit 1; }
done

# A package: its `stable` branch moves to a commit of main whose checks passed.
if [ "$project" = canvas ] || [ "$project" = stakwork ] || [ "$project" = client ]; then
  sha=$(gh api "repos/$repo/commits/${at:-$branch}" --jq .sha 2> /dev/null) ||
    { echo "no commit '${at:-$branch}' in $repo" >&2; exit 1; }
  case "$(gh api "repos/$repo/compare/$sha...$branch" --jq .status)" in
    ahead | identical) ;;
    *) echo "$at is not on $repo's $branch: only $branch's commits are promoted" >&2; exit 1 ;;
  esac
  subject=$(gh api "repos/$repo/commits/$sha" --jq '.commit.message | split("\n")[0]')
  checks=$(gh run list -R "$repo" --workflow checks.yml --commit "$sha" --limit 10 \
    --json status,conclusion,databaseId,url)
  if [ "$(jq 'map(select(.conclusion == "success")) | length' <<< "$checks")" -eq 0 ]; then
    busy=$(jq -r 'map(select(.status != "completed")) | first // empty | .databaseId' <<< "$checks")
    if [ -n "$busy" ]; then
      echo "the checks on ${sha::7} are still running. Wait for them, then run this again:" >&2
      echo "  gh run watch $busy -R $repo" >&2
    else
      failed=$(jq -r 'first // empty | " (ended \(.conclusion): \(.url))"' <<< "$checks")
      echo "the checks have not passed on ${sha::7}$failed. Fix them, or name an older commit to promote." >&2
    fi
    exit 1
  fi
  have=""
  if out=$(gh api "repos/$repo/git/ref/heads/stable" --jq .object.sha 2> /dev/null); then have=$out; fi
  if [ "$have" = "$sha" ]; then state="already stable"; else state="stable moves here"; fi
  printf '%-12s %s (%s)\n' "$repo" "${sha::7} $subject" "$state"
  if [ "$have" = "$sha" ]; then
    echo "stable is already at ${sha::7}: nothing to promote."
    exit 0
  fi
  [ -z "$dry_run" ] || exit 0
  if [ -n "$have" ]; then
    gh api -X PATCH "repos/$repo/git/refs/heads/stable" -f sha="$sha" -F force=true > /dev/null
  else
    gh api -X POST "repos/$repo/git/refs" -f ref=refs/heads/stable -f sha="$sha" > /dev/null
  fi
  now=$(gh api "repos/$repo/git/ref/heads/stable" --jq .object.sha)
  if [ "$now" != "$sha" ]; then
    echo "$repo's stable is ${now::7}, not ${sha::7}" >&2
    exit 1
  fi
  was=${have:-none}
  echo "$repo@stable → ${sha::7} (was ${was::7}); a box that follows it takes it within 10 minutes"
  exit 0
fi

# The registries answer anonymous pulls of these public images: ghcr.io
# strut's, stadeum's, the daemon's and mothership's, Docker Hub sphinx-voice's.
if [ "$project" = voice ]; then
  owner=sphinxlightning api=registry-1.docker.io
  token() { pull_token "https://auth.docker.io/token?service=registry.docker.io&scope=repository:$owner/$1:pull" "$1"; }
  name() { echo "$owner/$1"; }
else
  owner=stakwork api=ghcr.io
  token() { pull_token "https://ghcr.io/token?scope=repository:$owner/$1:pull" "$1"; }
  name() { echo "ghcr.io/$owner/$1"; }
fi
pull_token() { # URL IMAGE: an anonymous pull token. It stops without one: every tag would then look missing
  local t
  t=$(curl -fsS "$1" 2> /dev/null | jq -r '.token // empty') || true
  [ -n "$t" ] || { echo "$api gave no pull token for $(name "$2"). Try again." >&2; exit 1; }
  echo "$t"
}
digest() { # IMAGE TAG TOKEN: the tag's digest, or nothing when there is no such tag
  local headers status
  headers=$(curl -sSI -H "Authorization: Bearer $3" \
    -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' \
    "https://$api/v2/$owner/$1/manifests/$2" 2> /dev/null | tr -d '\r') || true
  status=$(awk '/^HTTP\// { s = $2 } END { print s }' <<< "$headers")
  case "$status" in
    200) awk 'tolower($1) == "docker-content-digest:" { print $2 }' <<< "$headers" ;;
    404) ;;
    # Anything else is no answer (a token refused, a limit, the registry
    # down). Taken for "no such tag", it reads as an image never built.
    *) echo "$api did not answer for $(name "$1"):$2 (HTTP ${status:-none}). Try again." >&2; exit 1 ;;
  esac
}

from=() want=() have=() moves=""

if [ -n "$by_release" ]; then
  image=${images[0]}
  if [ -n "$at" ]; then
    version=${at#v}
  else
    tag=$(gh release list -R "$repo" --exclude-drafts --exclude-pre-releases --limit 1 --json tagName --jq '.[0].tagName // empty')
    [ -n "$tag" ] || { echo "$repo has no release" >&2; exit 1; }
    version=${tag#v}
    # Its image is built when the release is published.
    build=$(gh run list -R "$repo" --workflow "$publish" --event release --limit 20 \
      --json headBranch,status,conclusion,databaseId,url |
      jq -r --arg tag "$tag" 'map(select(.headBranch == $tag)) | first // empty | "\(.status) \(.conclusion) \(.databaseId) \(.url)"')
    case "$build" in
      "") ;; # built some other way: the image's digest below says whether it is there
      completed\ success\ *) ;;
      completed\ *)
        echo "the image of $tag, its newest release, was not built: ${build##* }" >&2
        echo "Fix it, or name an older version to promote." >&2
        exit 1 ;;
      *)
        id=${build#* * }
        echo "the image of $tag, its newest release, is still being built. Wait for it, then run this again:" >&2
        echo "  gh run watch ${id%% *} -R $repo" >&2
        exit 1 ;;
    esac
  fi
  tok=$(token "$image")
  want[0]=$(digest "$image" "$tag_v$version" "$tok")
  if [ -z "${want[0]}" ]; then
    echo "no $(name "$image"):$tag_v$version image: publish the release v$version first" >&2
    exit 1
  fi
  from[0]="$version (release v$version)"
  have[0]=$(digest "$image" stable "$tok")
  [ "${have[0]}" = "${want[0]}" ] || moves=1
else
  if [ -n "$at" ]; then
    start=$(gh api "repos/$repo/commits/$at" --jq .sha 2> /dev/null) ||
      { echo "no commit '$at' in $repo" >&2; exit 1; }
    case "$(gh api "repos/$repo/compare/$start...$branch" --jq .status)" in
      ahead | identical) ;;
      *) echo "$at is not on $repo's $branch: only $branch's images are published" >&2; exit 1 ;;
    esac
  else
    runs=$(gh run list -R "$repo" --workflow "$publish" --branch "$branch" --limit 10 \
      --json databaseId,status,conclusion,headSha,url)
    busy=$(jq -r 'map(select(.status != "completed")) | first // empty | "\(.headSha[:7]) \(.databaseId)"' <<< "$runs")
    if [ -n "$busy" ]; then
      echo "$branch's images are still being published (${busy% *}). Wait for it, then run this again:" >&2
      echo "  gh run watch ${busy#* } -R $repo" >&2
      exit 1
    fi
    failed=$(jq -r '.[0] // empty | select(.conclusion != "success") | "\(.headSha[:7]), ended \(.conclusion): \(.url)"' <<< "$runs")
    if [ -n "$failed" ]; then
      echo "$branch's newest publish, at $failed" >&2
      echo "Fix it, or name an older commit to promote." >&2
      exit 1
    fi
    start=$branch
  fi

  # The branch's own history from START, newest first, with subjects: the
  # commits a push put at its head, which alone have images. That is each
  # commit's first parent, as stadeum's promote workflow walks it (`git
  # rev-list --first-parent --max-count=200`). GitHub lists a pull request's
  # own commits among them, a hundred a page, and a hundred commits can be a
  # dozen merges, so further pages are read as the walk needs them.
  look_back=200 listed='[]' page=0 more=1
  list_more() { # the next page of START's history, into `listed`; fails when there is none
    [ -n "$more" ] && [ "$page" -lt 30 ] || return 1
    page=$((page + 1))
    local got
    got=$(gh api "repos/$repo/commits?sha=$start&per_page=100&page=$page" \
      --jq '[.[] | {sha, parent: .parents[0].sha, subject: (.commit.message | split("\n")[0])}]') ||
      { echo "could not list $repo's commits" >&2; exit 1; }
    [ "$(jq length <<< "$got")" -eq 100 ] || more=""
    listed=$(jq -s add <<< "$listed $got")
  }
  own_line() { # that history as far as `listed` reaches: "sha subject" lines
    jq -r --arg head "$head_sha" '
      (map({key: .sha, value: .}) | from_entries) as $by
      | def line($sha): if $sha != null and $by[$sha] then $by[$sha], line($by[$sha].parent) else empty end;
      line($head) | "\(.sha) \(.subject)"' <<< "$listed"
  }
  list_more
  head_sha=$(jq -r '.[0].sha // empty' <<< "$listed")
  [ -n "$head_sha" ] || { echo "no commit at $start in $repo" >&2; exit 1; }
  commits=$(own_line)

  # For each image, the newest commit that has one: what the workflow will promote.
  for i in "${!images[@]}"; do
    image=${images[$i]} tok=$(token "${images[$i]}") n=0
    while [ "$n" -lt "$look_back" ]; do
      entry=$(sed -n "$((n + 1))p" <<< "$commits")
      if [ -z "$entry" ]; then
        # The line runs past what is listed: read on, or stop at the branch's first commit.
        list_more || break
        commits=$(own_line)
        continue
      fi
      sha=${entry%% *}
      d=$(digest "$image" "${sha::7}" "$tok")
      if [ -n "$d" ]; then
        from[i]="${sha::7} ${entry#* }" want[i]=$d
        break
      fi
      n=$((n + 1))
    done
    if [ -z "${want[i]:-}" ]; then
      echo "no $(name "$image") image at or before ${head_sha::7} in $branch's last $look_back commits of its own (a pull request's are not counted)" >&2
      exit 1
    fi
    have[i]=$(digest "$image" stable "$tok")
    [ "${have[i]}" = "${want[i]}" ] || moves=1
  done
fi

for i in "${!images[@]}"; do
  if [ "${have[i]}" = "${want[i]}" ]; then state="already stable"; else state="stable moves here"; fi
  printf '%-12s %s (%s)\n' "${images[$i]}" "${from[i]}" "$state"
done
if [ -z "$moves" ]; then
  echo "$project's stable is already there: nothing to promote."
  exit 0
fi
[ -z "$dry_run" ] || exit 0

# strut's and the daemon's workflows want the commit the image was built at;
# stadeum's finds each image at or before the commit it is given;
# sphinx-voice's and mothership's take the release's version.
case "$project" in
  strut | daemon) inputs=(-f commit="${from[0]%% *}") ;;
  stadeum) inputs=(-f commit="$head_sha") ;;
  voice | mothership) inputs=(-f version="$version") ;;
esac
out=$(gh workflow run "$promote" -R "$repo" --ref "$branch" "${inputs[@]}" -f channel=stable 2>&1) ||
  { echo "$out" >&2; exit 1; }
run=$(grep -oE 'runs/[0-9]+' <<< "$out" | head -1 | cut -d/ -f2 || true)
if [ -z "$run" ]; then
  echo "$out"
  echo "started: follow it at https://github.com/$repo/actions/workflows/$promote"
  exit 0
fi
echo "promoting: https://github.com/$repo/actions/runs/$run"
# A run just dispatched can answer 404 for a few seconds, and again after it
# has answered once, so a watch that fails is not a run that failed
# (2026-12-03: a promote that passed read as failed). The run's own
# conclusion is the verdict: watch again until GitHub gives one.
conclusion=""
for _ in $(seq 30); do
  gh run watch "$run" -R "$repo" --compact 2> /dev/null || true
  conclusion=$(gh run view "$run" -R "$repo" --json conclusion --jq '.conclusion // empty' 2> /dev/null) || true
  [ -z "$conclusion" ] || break
  sleep 2
done
case "$conclusion" in
  success) ;;
  "")
    echo "GitHub did not say how the promote ended. See it, then run this again to check the tags: https://github.com/$repo/actions/runs/$run" >&2
    exit 1 ;;
  *)
    echo "the promote failed ($conclusion): https://github.com/$repo/actions/runs/$run" >&2
    exit 1 ;;
esac

for i in "${!images[@]}"; do
  now=$(digest "${images[$i]}" stable "$(token "${images[$i]}")")
  if [ "$now" != "${want[i]}" ]; then
    echo "$(name "${images[$i]}"):stable is ${now:-missing}, not ${want[i]}" >&2
    exit 1
  fi
  echo "$(name "${images[$i]}"):stable → ${from[i]%% *} ($now)"
done
