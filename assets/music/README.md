# assets/music —— 收录曲与流式分段

这里有两套文件，**互相不能替代**：

| 路径 | 用途 | 谁会用到 |
| --- | --- | --- |
| `*.mp3`（12 首原曲） | 整首渐进播放 | 不支持 `MediaSource('audio/mpeg')` 的浏览器（iOS Safari），回退用 |
| `seg/<id>/NNN.mp3`（6 s 分段） | 按需取段、流式 append | 支持 MSE 的浏览器（Chrome / Edge / Firefox / Android），主路径 |

站点是纯静态的，**运行时不构建、不依赖任何第三方库**；分段只是构建期生成好的静态文件。

## 为什么要切段

Cloudflare Pages 的静态资源不支持 HTTP Range：`curl -r 0-1023` 返回 `200` + 整个文件。
于是 `<audio src="整首.mp3">` 拿不到可 seek 区间，拖进度条只能等整首下完
（4.4 MB / 400 kbps ≈ 88 s）。把音频切成小文件后，「从中间开始播」就变成
「取目标所在的那一段」（≈ 96–235 KB），任何静态托管都能做到。

## 分段规则

- 每段 **6 s**，用 `-c copy` 切（不重新编码，音质与原曲一致）。
- 切点是**帧边界**：每段都是整数个 MPEG 帧，把所有段按顺序拼起来与原曲音频**逐字节一致**。
- 去掉了每段自带的 ID3v2 头与 `Xing/Info` 帧（ffmpeg 写分段时会给除第一段外的每段塞一个
  Info 帧，不去掉的话段间会多出 24 ms 的空帧、时间轴会漂）。
- 太短的尾段（< 0.3 s）并进前一段，避免多一个请求。

## 重新生成（需要本机有 ffmpeg/ffprobe）

```bash
cd assets/music
ffmpeg -v error -y -i <id>.mp3 -c copy -f segment -segment_time 6 \
  -reset_timestamps 1 -map_metadata -1 -write_xing 0 -write_id3v1 0 \
  seg/<id>/%03d.mp3
# 然后逐段去掉文件头的 ID3v2 与 Xing/Info 帧（纯 MPEG 帧 → 可直接拼接/append）
```

`js/music.js` 里的 `SEG_START`（每段真实开始时间，毫秒）和 `SEG_TOTAL`（整首时长）
必须与生成结果一致，它们是逐帧解析分段文件算出来的：段文件名不会告诉你时间，
而 MSE 的 `timestampOffset` 要求精确的段起点，否则段间会出现重叠/空隙。

校验（应为 12/12 一致）：

```bash
# 拼接所有段 == 原曲去掉 ID3/Info 帧后的音频字节
```

## 缓存

`_headers` 给 `/assets/music/seg/*` 和 `/assets/music/*.mp3` 都设了
`public, max-age=31536000, immutable`——这些文件内容固定。**换歌或重新切段时
务必改文件名/目录名**（例如加版本号），否则老访客会一直用缓存里的旧文件。
