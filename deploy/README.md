# 按备案上线：完整清单

目标：给国内用户一个 `https://<子域名>/m` 的地址，手机用流量也能连自己家的 DSH。

## 0. 先明确一个边界

| 你要做的事 | 需要的主体 |
|---|---|
| 自己用 / 给熟人内测，不收费 | **个人备案**即可 |
| 收钱卖服务 | **企业或个体户**主体 + 经营范围含「互联网信息服务」 |

个人备案的网站**不得有经营性内容**（不能挂价格、不能收款）。这条是硬规则，被举报一次就是关停 + 备案号进黑名单。

## 1. 买域名

- 注册商：阿里云 / 腾讯云（和服务器同一家，备案流程最顺）
- 后缀：`.com` 或 `.cn`，约 ¥30~60/年
- 实名认证：买完立刻做（个人身份证），否则域名会被 hold

## 2. 买服务器（境内）

| 档位 | 配置 | 价格 | 用途 |
|---|---|---|---|
| 起步 | 2C2G 3~4Mbps | ¥50~80/月 | 内测够用 |
| 稳定 | 2C4G 5~6Mbps | ¥100~150/月 | 十几个用户 |

> 备案要求服务器**已购买且有效期 ≥ 3 个月**，所以别买 1 个月的。

## 3. 备案（阿里云/腾讯云 App 里点「备案」）

材料：

- [ ] 身份证正反面
- [ ] 手持身份证照片（或 App 人脸核验）
- [ ] 域名证书（控制台可下载）
- [ ] 服务器实例（需已实名）
- [ ] 网站名称、服务内容描述（写「个人技术学习与远程办公工具」这类，**不要写「出售」「代理」**）
- [ ] 应急联系电话

时间：**7~20 个工作日**，期间可以先用 `IP:端口` 内测。

## 4. 备案通过后：接 HTTPS

```sh
# 1) 装 Caddy
apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list
apt update && apt install -y caddy

# 2) 用仓库里的模板
cp deploy/Caddyfile /etc/caddy/Caddyfile
# 把 user1.example.com 换成 你的子域名，email 换成你的邮箱

# 3) 解析：A 记录 user1 → 服务器公网 IP
systemctl reload caddy
```

Caddy 会自动申请 Let's Encrypt 证书（需要 80/443 放行）。

## 5. 部署 relay

```sh
scp -r dsh-tunnel root@<IP>:/root/
ssh root@<IP>
cd /root/dsh-tunnel && bash deploy/install.sh

cd /opt/dsh-relay
node admin.mjs add 用户A --port 8081
systemctl restart dsh-relay
curl http://127.0.0.1:8081/_relay/health
```

## 6. 给用户的两句话

```
1. 你电脑上装插件：dsh plugin --profile web add dsh-mobile-chat
2. 跑这条命令（窗口别关）：
   node client.mjs --server https://用户A.你的域名 --token <token>
   然后手机打开 https://用户A.你的域名/m，扫码配对
```

## 7. 上线后要盯的三件事

- **带宽**：`iftop -i eth0`，图片上传是主要消耗；
- **滥用**：`journalctl -u dsh-relay | grep 429` 看有没有人刷；
- **证书**：`caddy` 自动续期，但要保证 80 端口一直通。

## 8. 不适合做的事

- ❌ 个人备案下挂收款码
- ❌ 把 relay 当通用代理（路径白名单已经挡掉，但别自己改宽）
- ❌ 日志里留请求正文（设备凭据会泄露）
