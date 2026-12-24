---
name: xiangongyun
description: Manage Xiangongyun (仙宫云) GPU cloud resources via its Open API (instances, deployment, private images, account).
---

# Xiangongyun (仙宫云) Open API Skill

Use this skill when the user wants to query or manage GPU compute resources on **仙宫云 (Xiangongyun)**.

## Authentication & Configuration

Read credentials from `~/.config/xiangongyun/config.json` (or `$XIANGONGYUN_CONFIG_FILE` / `$XDG_CONFIG_HOME/xiangongyun/config.json`), or from environment variable `XIANGONGYUN_API_KEY`:

```json
{
  "api_key": "<YOUR_API_KEY>",
  "base_url": "https://api.xiangongyun.com"
}
```

- **Base URL**: `https://api.xiangongyun.com` (or `base_url` from config / `XIANGONGYUN_BASE_URL`)
- **Auth Header**: `Authorization: Bearer <api_key>`
- **Content-Type**: `application/json`
- Never echo or print the raw `api_key` in logs or responses.
- If no API key is configured, ask the user to configure it in **Fox CLI 设置 → 第三方服务 → 仙宫云**.

## Common Open API Endpoints

Reference documentation: `https://api-playground.xiangongyun.com`

### Instances
- List instances: `GET /open/instances`
- Get instance detail: `GET /open/instance/{id}`
- Deploy / create instance: `POST /open/instance/deploy`
- Instance lifecycle (boot / shutdown / release / restart): check exact path & payload on `https://api-playground.xiangongyun.com` if needed.

### Private Images & Account
- Private images & account endpoints are under `/open/...` using the same `Authorization: Bearer <api_key>` header.

## Example Call (Node / curl)

```bash
API_KEY=$(node -e "const fs=require('fs'),os=require('os'),p=require('path');const f=process.env.XIANGONGYUN_CONFIG_FILE||p.join(process.env.XDG_CONFIG_HOME||p.join(os.homedir(),'.config'),'xiangongyun','config.json');console.log(process.env.XIANGONGYUN_API_KEY||(fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')).api_key||'':''));")
curl -sS -H "Authorization: Bearer $API_KEY" "https://api.xiangongyun.com/open/instances"
```

## Safety Rules

1. Always confirm with the user before creating/deploying, shutting down, or destroying GPU instances (billing impact / data loss).
2. Read-only queries (listing instances, checking status/balance/images) can be run directly.
3. Never expose `api_key` in output.
