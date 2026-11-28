# dsh-mobile-relay

> **非官方项目**：与 DeepSeek 官方无关，仅用于自建中转。DSH 是其权利人的产品名称。

把家里电脑上的 [DSH](https://www.npmjs.com/package/@deepseek-ai/dsh) 手机页（`dsh-mobile-chat` 插件提供）带到公网，出门用 4G/5G 也能连自己的 agent。

- **不用公网 IP**：本机主动向外拨，家里在 NAT 后面也能用
- **不依赖第三方隧道**：一台自己的 VPS 就够
- **只暴露手机页**：桌面 UI 和 API 控制面一律 404
- **零依赖**：纯 Node 标准库，不用 WebSocket

```
手机(4G/5G) ──https──> 你的 VPS:8081 ──反向长轮询──> 家里电脑 127.0.0.1:3080
```

## 一键安装

**Windows**

```powershell
.\install\install.ps1 -Server http://<VPS_IP>:8081 -Token <token>
```

**Linux / macOS**

```sh
bash install/install.sh --server http://<VPS_IP>:8081 --token <token>
```

两件事都自动做了：装 `dsh-mobile-chat` 插件、把客户端设成开机自启。装完会跑一次自检：

```
✓ Node  22.22.2
✓ 插件 dsh-mobile-chat  已安装（profile: web）
✓ 服务器  http://8.137.217.147:8081 可达（tenant: me）
✓ 隧道  在线，11 路等待
```

## 自检

```sh
dsh-relay doctor --server http://<VPS_IP>:8081
```

哪一项是 `✗`，下面会给对应修法。

## 安装

```sh
npm i -g dsh-mobile-relay
```

需要 Node 20+。

### 从源码运行（不用 npm）

```sh
git clone https://github.com/imtokenxinluo/dsh-mobile-relay.git
cd dsh-mobile-relay

node bin.mjs add me --port 8081        # 服务器上：开租户
node bin.mjs server --host 0.0.0.0     # 服务器上：起服务

node bin.mjs client --server http://<VPS_IP>:8081 --token <token>   # 电脑上：连过去
```

想装成全局命令：

```sh
npm i -g .
dsh-relay list
```

## 服务器侧（有公网 IP 的机器）

```sh
dsh-relay add me --port 8081
# 记下输出的 token

dsh-relay server --host 0.0.0.0
```

常驻运行：把仓库里的 `deploy/dsh-relay.service` 装成 systemd 服务，或者用 `nssm`（Windows）。

健康检查：

```sh
dsh-relay health http://127.0.0.1:8081
# {"ok":true,"tenant":"me","online":false,...}
```

## 电脑侧（跑 DSH 的机器）

```sh
dsh-relay client --server http://<VPS_IP>:8081 --token <token>
```

窗口要一直开着。看到 `dsh-relay client → …` 就通了。

> `--target` 默认 `http://127.0.0.1:3080`；如果 DSH 只绑了局域网地址，改成 `--target http://192.168.x.x:3080`。

## 手机侧

```sh
http://<VPS_IP>:8081/m
```

在电脑上点 DSH 顶栏的手机图标，扫码配对即可。

## 多租户

一个端口一个租户，互不影响：

```sh
dsh-relay add alice --port 8082
dsh-relay add bob   --port 8083
dsh-relay list
dsh-relay rotate alice   # 换 token，客户端要同步改
dsh-relay remove bob
```

改完租户要重启 `dsh-relay server`。

## HTTPS

没有 TLS 时，设备凭据会以明文经过公网。用 Caddy 一行就能加密：

```sh
caddy reverse-proxy --from https://user1.example.com --to 127.0.0.1:8081
```

`deploy/Caddyfile` 里有完整配置（含长轮询需要的关闭缓冲）。

## 安全边界

| 项 | 说明 |
|---|---|
| 路径白名单 | 只放 `/m`、`/m/*`、`/api/mobile/v1/*` |
| 鉴权 | 租户 token（恒定时间比较） |
| 限流 | 每租户默认 40 req/s，超出 429 |
| 体积 | 单请求默认上限 8 MB |
| 日志 | 不记录请求正文 |

## 已知限制

- **SSE 走不了**：长轮询承载不了无限流，`/session/stream` 直接返回 501，手机页会自动回落到 2.5 秒轮询（空闲时 8 秒 + 增量拉取）；
- 单客户端并发默认 4 路，够一个手机页面用；
- 一台 2 核 2G / 4 Mbps 的机器大约能同时服务十几个活跃用户。

## 许可证

MIT
