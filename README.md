# 商品图 Agent

## 本地运行

1. 在项目目录执行 `npm start`。
2. 打开 `http://127.0.0.1:4173`。
3. 上传商品图，选择画幅、场景和数量，再点击「生成商品图」。

Dify API 地址由项目根目录的 `.env` 提供。macOS 上 API 密钥保存在登录钥匙串的 `product-image-agent-backend` 项目项中，由本地 Node 服务在启动时读取；网页请求发往本地代理。`.env` 已加入 Git 忽略名单。

## 生成流程

- 浏览器用 Canvas 将商品图压缩成 JPEG，并限制在 3 MB 以内。
- 本地服务把图片上传到 Dify `/files/upload`，再通过 Chatflow `/chat-messages` 的流式模式提交输入变量 `product_image`、`ratio`、`scene`、`count`。
- 页面按 Dify 文件路径去重；同一文件的不同签名 URL 只展示一次。
- 下载请求通过本地代理从 Dify 文件域名取回成图，返回附件文件。

