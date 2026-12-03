# 表情包

dsh-TA 的 npm 包不包含第三方表情素材，代码和文档使用 MIT 许可。

表情包是用户自己安装的本地资源。没有可用 Pack 时，`ta_sticker` 工具不会注册。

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
  "variants": ["default"],
  "stickers": [
    {
      "id": "happy",
      "emotion": ["开心"],
      "file": "images/happy.png",
      "text": "开心",
      "visibility": "public"
    }
  ]
}
```

规则：

- `file` 必须是 Pack 目录内的相对路径。
- 支持 PNG/GIF/WebP；不要填远程 URL。
- 每个 emotion 至少一张；重复 emotion 会随机选。
- `visibility` 可选 `public` 或 `agent`；当前版本不做用户选择器。
- Pack 的素材来源和许可由安装者负责；如果你分发 Pack，请自行保留相应的 License/署名。
- 不要删除已使用过版本中的素材；历史消息可能还需要回放。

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

未来增加选择界面时，会复用同一份 registry，不需要改 Pack 格式。
