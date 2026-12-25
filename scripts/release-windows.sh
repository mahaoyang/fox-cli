#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

repo=mahaoyang/fox-cli
windows_node=${FOX_WINDOWS_NODE:-/mnt/c/Users/99263/AppData/Roaming/fnm/node-versions/v26.13.0/installation/node.exe}
version=$(node -p "require('./package.json').version")
tag=v$version
asset="release/windows/Fox CLI Setup $version.exe"
fail() { printf '%s\n' "$*" >&2; exit 1; }

[[ $version =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || fail '正式版本须为 X.Y.Z'
[[ $(git branch --show-current) == main && -z $(git status --porcelain) ]] || fail '请在干净的 main 分支上发布'
[[ -x $windows_node ]] || fail '请用 FOX_WINDOWS_NODE 指定 Windows x64 node.exe 的绝对路径'
gh auth status --hostname github.com >/dev/null 2>&1 || fail '请先登录 GitHub CLI'
commit=$(git rev-parse HEAD)
if git show-ref --verify --quiet "refs/tags/$tag"; then
  [[ $(git cat-file -t "refs/tags/$tag") == tag && $(git rev-parse "$tag^{commit}") == "$commit" ]] || fail "$tag 必须是指向当前提交的附注标签"
fi
draft=$(gh release view "$tag" --repo "$repo" --json isDraft --jq .isDraft 2>/dev/null || true)
[[ $draft != false ]] || fail "$tag 已发布，请递增版本号"

npm test
node scripts/check-claude-prices.mjs

notes=(--generate-notes)
if [[ $# -gt 0 ]]; then notes=(--notes-file "$1"); fi
"$windows_node" scripts/build-windows.mjs < /dev/null
[[ $(git rev-parse HEAD) == "$commit" && -z $(git status --porcelain) ]] || fail '构建期间源码或提交发生变化'
digest=$(sha256sum "$asset" | cut -d ' ' -f 1)
size=$(stat -c '%s' "$asset")

if ! git show-ref --verify --quiet "refs/tags/$tag"; then git tag -a "$tag" "$commit" -m "Fox CLI $tag"; fi
git push --atomic origin "$commit:refs/heads/main" "refs/tags/$tag"
if [[ $draft != true ]]; then
  gh release create "$tag" --repo "$repo" --verify-tag --draft --title "Fox CLI $tag" "${notes[@]}"
fi
asset_name=Fox.CLI.Setup.$version.exe
release_id=$(gh release view "$tag" --repo "$repo" --json databaseId --jq .databaseId)
read_remote_asset() {
  gh api "repos/$repo/releases/$release_id/assets" --jq '.[] | select(.name == "'"$asset_name"'") | [.state, .digest, (.size | tostring)] | @tsv'
}
expected=$(printf 'uploaded\tsha256:%s\t%s' "$digest" "$size")
if [[ $(read_remote_asset) != "$expected" ]]; then
  upload_dir=$(mktemp -d)
  trap 'rm -f -- "$upload_dir/$asset_name"; rmdir -- "$upload_dir"' EXIT
  ln "$asset" "$upload_dir/$asset_name" 2>/dev/null || cp "$asset" "$upload_dir/$asset_name"
  gh release upload "$tag" "$upload_dir/$asset_name" --repo "$repo" --clobber
fi
[[ $(read_remote_asset) == "$expected" ]] || fail 'GitHub 安装包的状态、大小或 SHA256 不匹配，Release 保留为草稿'
gh release edit "$tag" --repo "$repo" --draft=false --latest

# 发布成功后仅保留本次安装包。
find release/windows -mindepth 1 ! -path "$asset" -delete
