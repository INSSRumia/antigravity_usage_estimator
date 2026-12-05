---
name: usage-estimator
description: Open the Antigravity Usage Estimator sidecar panel to inspect 5-hour and weekly quota windows, switch Pro pricing tiers, compare estimates, and export CSV reports.
---

# 用量推断面板

当用户希望查看 Antigravity 的 5 小时窗口 / 周额度统计、切换正价/低价 Pro 单价、配置各模型周额度价格或导出 CSV 时：

1. 如果插件已启用，直接向用户提供打开辅助面板的链接（将 `<dir>` 替换为实际插件目录名，默认通过 git clone 安装时为 `antigravity_usage_estimator`）：
   `[用量推断](sidecar://antigravity_usage_estimator/usage_panel/)`
2. 说明当前 Antigravity 未向插件提供官方实时配额/重置时间接口，可在「5小时窗口」与「周额度」分页手动输入界面显示的重置时间与实际用量进行对比校准。
