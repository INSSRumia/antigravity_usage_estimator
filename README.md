# Antigravity 用量推断插件

统计本地 Antigravity `transcript.jsonl` 中各模型的 Token 用量，提供 **5 小时窗口估算对比** 与 **全量历史 CSV 导出**，以 Sidecar UI 面板直接嵌入 Antigravity 右侧辅助栏。

## 安装方法（Clone 即安装完成）

前置依赖：已安装 **Antigravity** 与 **Node.js (18+)**（插件本身零第三方 npm 依赖）。

### Windows (PowerShell)
```powershell
mkdir -Force "$env:USERPROFILE\.gemini\config\plugins" | Out-Null
cd "$env:USERPROFILE\.gemini\config\plugins"
git clone https://github.com/INSSRumia/antigravity_usage_estimator.git
```

### macOS / Linux
```bash
mkdir -p ~/.gemini/config/plugins
cd ~/.gemini/config/plugins
git clone https://github.com/INSSRumia/antigravity_usage_estimator.git
```

克隆完成后无需重启，在 Antigravity 的 **Customizations（自定义）** 中确认插件已启用，即可在右侧辅助面板 `+` 菜单中打开 **用量推断**。

## 更新方法

进入插件目录执行 `git pull`，然后在 **Customizations** 中将该插件**关闭再重新开启**（或重启 Antigravity）即可加载新版后端代码。用户的单价与窗口设置保存在 `~/.gemini/antigravity/plugin_data/antigravity-usage-estimator/settings.json`，更新不会丢失配置。

```bash
git pull
```

## 功能说明

1. **5小时窗口对比（默认分页）**：
   - 默认统计最近 5 小时滚动窗口内各模型 Token 用量，也支持输入当前界面显示的重置时间或剩余倒计时锁定 `[重置时间 - 5小时, 重置时间]` 窗口。
   - 支持手动填入界面显示的实际用量，实时对比「公式估算用量」与「实际用量」的差值与比例。
2. **全量历史与导出**：
   - 扫描当前用户所有会话的 `transcript.jsonl`，最新会话排在最上面。
   - 按模型系列独立配置三类 Token 单价（`Neon` 默认 `20 / 0.2 / 20`；其他模型系列默认 `0`，可自定义并持久化保存）。
   - 支持导出 UTF-8 BOM CSV，顶部标记公式与汇总数值；默认不携带对话名字以保护隐私，可按需勾选。
