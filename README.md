# 新版排行榜

> rank 0.1.1 · HydroOJ 插件

新版自研插件：新版排行榜，取代核心的 `/ranking`。做题榜分 日榜 / 周榜 / 月榜 / 总榜（按窗口期内 AC 的题目数）；装了硬币插件就多一张 硬币榜（按当前余额），装了宠物插件就多一张 宠物战力榜（按出战宠物战力）。旧的 `/ranking` 会被 302 跳到 `/rank`。

## 演示视频

> [观看中文配音介绍视频](https://github.com/robinchen12/hydro-addon-rank/releases/tag/video)（1280×720，约 1 分钟）

## 功能

- 新版排行榜，取代核心的 `/ranking`
- 做题榜分 日榜 / 周榜 / 月榜 / 总榜（按窗口期内 AC 的题目数）
- 装了硬币插件就多一张 硬币榜（按当前余额），装了宠物插件就多一张 宠物战力榜（按出战宠物战力）
- 旧的 `/ranking` 会被 302 跳到 `/rank`

## 路由

`/rank`（`?type=solve\

## 安装

```bash
# 1. 放进 Hydro 的 addons 目录
git clone https://github.com/robinchen12/hydro-addon-rank.git /root/.hydro/addons/rank

# 2. 登记到 /root/.hydro/addon.json 的 addons 数组
#    形如 "/root/.hydro/addons/rank"

# 3. 重启
pm2 restart hydrooj
```

## 配置

安装后在「控制面板 → 系统设置」中搜索 `rank` 对应的配置项。部分插件需要先安装同站点的其他插件（如宠物/课程依赖硬币系统），请按「功能」一节说明准备。

## 兼容

- HydroOJ 5.x Community
- Node.js 18+

## License

MIT，详见 [LICENSE](./LICENSE)
