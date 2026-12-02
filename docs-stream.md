# 流式通道：切换与回退

> 2026-12-01 起，中转有两条并行通道。**旧的 8081 不动**，新的 8082 是流式。

## 两条通道

| | 旧通道（8081） | 新通道（8082） |
|---|---|---|
| 程序 | `relay.mjs` + `client.mjs` | `relay-stream.mjs` + `client-stream.mjs` |
| 协议 | 一问一答（整包） | open → chunk* → end（分块） |
| SSE | 不支持（501） | **支持** |
| 页面行为 | 回落 1.2 秒轮询 | 常驻长连接，逐字输出 |
| 用途 | 保底 | 主力（验证通过后） |

## 服务端（阿里云）

已部署为 systemd 服务：

```bash
systemctl status dsh-relay-stream
systemctl restart dsh-relay-stream
journalctl -u dsh-relay-stream -f
```

- 程序：`/opt/dsh-relay/relay-stream.mjs`
- 端口：`8082`
- token：在 `/etc/systemd/system/dsh-relay-stream.service` 的 `Environment=` 行

**还需要在阿里云控制台放行 TCP 8082**（轻量应用服务器 → 防火墙 → 添加规则）。

## 本机（跑 agent 的电脑）

```bat
D:\tool\claude_code\dsh-mobile-relay\start-stream-client.bat
```

里面有 `SERVER` 和 `TOKEN` 两个变量，改成服务端那组即可。

## 切换步骤（人在电脑前再做）

1. 服务端放行 8082，`curl http://<服务器>:8082/_relay/health` 应返回 `online:false`
2. 本机启动 `start-stream-client.bat`，health 变成 `online:true`
3. 手机打开 `http://<服务器>:8082/m`，重新配对一次
4. 进会话，确认：输出是逐字的、且 `inflight` 常驻 1

## 回退（出问题就做这个）

```
1. 关掉 start-stream-client.bat 的窗口
2. 手机打开 https://dshnode.com/m  ← 旧通道一直在跑
3. 如果配对失效，重新扫旧通道的二维码
```

旧通道在整个改造期间**没有改动过一行**，所以回退一定可用。

## 已知差异与限制

- 新通道不做路径白名单（`--pair-code` 是它的门禁）；旧通道只放行 `/m` 与 `/api/mobile/v1/`
- 新通道的配对 cookie 名是 `dshm_gate`，与页面自身的设备 token 是两套东西
- **同机多服务共用 127.0.0.1 时 cookie 会串**（Cookie 不按端口隔离），做多租户时要隔离域名
- 空闲超时默认 120 秒，每块数据会重置；SSE 长连接不会被误杀

## 待办

- [ ] 阿里云放行 8082
- [ ] `/session-archive` 等路径在真机回归
- [ ] HTTPS 后把两条都收到 Caddy 后面（`/m` → 8081，`/stream` → 8082）
