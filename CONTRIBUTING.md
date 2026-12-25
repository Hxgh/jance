# 贡献指南

提交代码前请先阅读 [工程规则](AGENTS.md)（三区物理隔离、`tauri-kit` 与 T3 Code 上游同步约定见 [UPSTREAM.md](UPSTREAM.md)），并确保本地全量门禁通过：

```sh
pnpm install --frozen-lockfile
bash scripts/check.sh
```

- **改动边界**：`third-party/t3code/` 清单里的原件与 `kit/` 基座文件不得直接魔改；新增自研业务代码按 `core/`、`shell/`、`explorer/`、`git/`、`viewers/`、`styles/` 单向分层归位。
- **测试隔离**：自动化测试与手工验收仅操作临时目录与临时仓库，绝不修改真实仓库或个人配置目录。
- **隐私脱敏**：提交代码、Issue 或 PR 时请先去除本机用户路径、真实邮箱、令牌、密钥与内网 IP；安全漏洞请按 [安全报告](SECURITY.md) 私下反馈。
