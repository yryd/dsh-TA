# 第三方数据与许可

本文件记录 dsh-TA 打包或运行时使用的第三方数据、许可与引用要求。

## 出门种子 · 紧凑中文词库

`src/host/outing/seeds/seeds.json` 是从下列开源词表派生的预过滤紧凑词库（15,000 词，约 300 KB，2–6 个汉字，带分类与词频）。派生脚本：`scripts/build-seeds.mjs`。

字段格式：

```json
{
  "version": 1,
  "categories": ["general", "it", "finance", "idiom", "place", "history", "poem", "medical", "food", "law", "car", "animal"],
  "words": [["城市", 0, 25084]]
}
```

每个词条是 `[词, 分类下标, 文档频率]`。分类下标指向 `categories`；词表内全局去重。

### 1. jieba

- 项目：https://github.com/fxsjy/jieba
- 使用文件：`jieba/dict.txt`（`general` 分类的来源）
- 许可：MIT
- 版权：Copyright (c) 2013 Sun Junyi

MIT 许可允许在保留版权声明与许可声明的前提下使用、复制、修改、合并、发布、分发、再许可和/或销售本软件。

### 2. THUOCL（清华大学开放中文词库）

- 项目：https://github.com/thunlp/THUOCL
- 使用文件：`THUOCL_IT.txt`、`THUOCL_caijing.txt`、`THUOCL_chengyu.txt`、`THUOCL_diming.txt`、`THUOCL_lishimingren.txt`、`THUOCL_poem.txt`、`THUOCL_medical.txt`、`THUOCL_food.txt`、`THUOCL_law.txt`、`THUOCL_car.txt`、`THUOCL_animal.txt`
- 许可：THUOCL 面向大学、研究所、企业、机构和个人免费开放，可用于研究与商业。
- 要求：在基于 THUOCL 的成果中声明“使用了清华大学开放中文词库”，并按 THUOCL 指定格式引用：

```text
中文：韩世依, 张钰晖, 马云山, 涂存超, 郭志芃, 刘知远, 孙茂松. THUOCL：清华大学开放中文词库. 2016.
英文：Shiyi Han, Yuhui Zhang, Yunshan Ma, Cunchao Tu, Zhipeng Guo, Zhiyuan Liu, Maosong Sun. THUOCL: Tsinghua Open Chinese Lexicon. 2016.
```

本项目声明：**使用了清华大学开放中文词库（THUOCL）**。

### 生成方式

- 2–6 个纯汉字（`[\u4e00-\u9fff]`），全局去重。
- jieba 只保留名词/动词/形容词等实词词性，避免“的、了、一个”这类虚词进入种子。
- 各分类按词频取前 N 条，配额见 `scripts/build-seeds.mjs`；分类词表不足时由 `general` 补齐。
- 生成时兼容 THUOCL 部分文件仅用 `\r` 分行（如 `THUOCL_diming.txt`）以及 UTF-8 BOM。
- 首版未使用 chinese-xinhua。

## 运行时在线来源（不打包数据）

出门“当下层”只请求公开接口，不缓存到磁盘，不随包分发内容：

- B 站热门：`https://api.bilibili.com/x/web-interface/popular`（非官方公开接口）
- 萌娘百科随机条目：`https://mzh.moegirl.org.cn/api.php`（MediaWiki API）
- 知乎热榜：`https://api.zhihu.com/topstory/hot-list`（非官方接口，默认关闭）

这些接口的内容版权归各自站点与作者所有；运行时只把标题当作不可信线索，不转载正文。
