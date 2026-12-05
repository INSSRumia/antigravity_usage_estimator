# Antigravity 用量推断插件

统计本地 Antigravity `transcript.jsonl` 中各模型的 Token 用量，提供 **5小时窗口对比**、**周额度对比**、**正价/低价 Pro 多模型计价** 与 **全量历史 CSV 导出**，以 Sidecar UI 面板直接嵌入 Antigravity 右侧辅助栏。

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

进入插件目录执行 `git pull`，然后在 **Customizations** 中将该插件**关闭再重新开启**（或重启 Antigravity）即可加载新版代码。用户的套餐选择、各模型单价与窗口设置保存在 `~/.gemini/antigravity/plugin_data/antigravity-usage-estimator/settings.json`，更新不会丢失配置。

```bash
git pull
```

## 五个功能分页说明

1. **5小时窗口（默认分页）**：
   - 支持「最近 5 小时滚动」或输入重置时间 / 剩余分钟锁定 `[重置时间 - 5小时, 重置时间]`。
   - 支持手动填入界面显示的实际 5 小时用量，对比公式估算与实际值的偏差。
2. **周额度**：
   - 支持「最近 7 天滚动」或输入周重置时间 / 剩余小时锁定 `[周重置时间 - 7天, 周重置时间]`。
   - 支持手动填入实际周用量，结合各模型周单价进行对比与推算。
3. **额度记录**：
   - 供用户记录当前五小时重置时间、周重置时间、剩余五小时额度、剩余周额度与套餐类型，并自动关联两个窗口内各模型的 Token 用量快照。
   - 支持导出 JSON / CSV 发给作者反推模型价格，数据中**绝不包含任何对话名称、内容或本地路径**。
4. **全量导出**：
   - 扫描全部历史会话（最新会话排在最上面），支持选择导出范围（全量 / 5小时窗口 / 周窗口）与计价体系，默认不携带对话名字以保护隐私。
5. **价格设置**：
   - 支持在 **正价 Pro** 与 **低价 Pro** 之间切换，两套套餐独立保存 5 小时单价与周额度单价：
     - **正价 Pro（5小时默认）**：`Neon` = `20 / 0.2 / 20`，`Hydrogen` = `10 / 0.1 / 10`。
     - **低价 Pro（5小时默认，额度减半故单价 2 倍）**：`Neon` = `40 / 0.4 / 40`，`Hydrogen` = `20 / 0.2 / 20`。
     - **周额度单价**：默认 `0 / 0 / 0`，支持按模型自定义保存。
