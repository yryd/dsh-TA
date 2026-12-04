# 表情包

dsh-TA 的 npm 包不包含第三方表情素材，代码和文档使用 MIT 许可。

表情包是用户自己安装的本地资源。没有可用 Pack 时，`ta_sticker` 工具不会注册。

下面的 `$TA_HOME` 指设置里的 `taHome`；产品不提供默认值，示例是 `~/TA`。

## Pack 目录

```text
$TA_HOME/stickers/packs/<id>@<version>/
├── pack.json
├── images/
└── ...                 # 可选：来源、许可、署名说明
```

## pack.json

```json
{
  "schemaVersion": 1,
  "id": "my-pack",
  "name": "我的表情",
  "version": "1.0.0",
  "defaultVariant": "default",
  "variants": {
    "default": "images/happy.png"
  },
  "stickers": [
    {
      "id": "happy",
      "emotion": ["开心"],
      "file": "images/happy.png",
      "text": "开心"
    }
  ]
}
```

规则：

- `file` 必须是 Pack 目录内的相对路径，不能是绝对路径或含 `..`。
- 支持 PNG/GIF/WebP/JPG/JPEG；不要填远程 URL。
- `variants` 是对象，不是数组；键是变体名，值也是 Pack 内相对路径。单个 sticker 的 `variants` 优先，Pack 级 `variants` 作为回退。
- 不在 `pack.json` 中声明 `defaultVariant` 时使用 `default`。
- 每个 emotion 至少一张；重复 emotion 会随机选。
- Pack 的素材来源和许可由安装者负责；如果你分发 Pack，请自行保留相应的 License/署名。
- 不要删除已使用过版本中的素材；历史消息可能还需要回放。

Pack 只在 host 加载时扫描。安装或修改 Pack 后，需要重载/重启 host；已经存在的 Ta 会话还需要新会话或重新注册工具后才会看到 `ta_sticker`。

## 发送频率

默认同一会话 30 分钟内最多一张，每天最多 12 张。Host 配置项 `stickerMinGapMinutes` / `stickerMaxPerDay` 可调；`stickerMinGapMinutes: 0` 关闭间隔限制。这两项暂不显示在设置面板。

## 启用

```json
{
  "activePack": "my-pack@1.0.0",
  "activeVariant": "default"
}
```

写入：

```text
$TA_HOME/state/stickers.json
```

## 多 Pack

同一目录下可以放多个 `id@version`。Host 会扫描并校验所有 Pack；当前只有一个 active Pack。

只有一个 Pack 时会自动使用它；有多个 Pack 时必须在上面的 `state/stickers.json` 中写 `activePack`，否则 `ta_sticker` 不注册。

未来增加选择界面时，会复用同一份 registry，不需要改 Pack 格式。
