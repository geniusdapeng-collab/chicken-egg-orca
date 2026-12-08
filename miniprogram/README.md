# 《小鸡下蛋》微信小程序开发预览

包含邮箱账号登录、家庭工作台、账本、凭证、草稿、现金日历、目标、站内提醒和照护优先。平行世界可自己选择外套券或接龙课包。选中后显示对应的无登录演练。登录后可从服务端实际创建演练、选择事件、重生、读取存档，并把事件带到只读预览。预览页不提交真实待办、不确认交易。

## 快速记账

登录后打开「快速记账」。输入文字可提取候选字段，也可直接手填；编辑事项、日期与金额并选中账户后保存待核对草稿。发生网络错误时，在本页重试同一草稿会沿用请求编号。真实入账需要本人在工作台再次核对。

当服务端启用识别时，先开启本人识别偏好，再逐份确认发送。小程序可从相册选择一张 JPG、PNG 或 WebP，或录制最多 20 秒的语音。录制结束后检查 16 位 PCM WAV 格式。设备或开发工具录音不可用时，可从微信聊天选择符合要求的 WAV 或手填。截图发送前请先遮挡无关信息。识别只填入可编辑文字，用户核对后才提取字段和保存草稿。取消选择或未勾选本份同意时不会提交材料。

设备接口依据 [微信官方 API 类型定义与生成文档](https://github.com/wechat-miniprogram/api-typings/blob/master/types/wx/lib.wx.api.d.ts)、[选择图片](https://developers.weixin.qq.com/miniprogram/dev/api/media/video/wx.chooseMedia.html)、[录音参数](https://developers.weixin.qq.com/miniprogram/dev/api/media/recorder/RecorderManager.start.html)、[聊天文件选择](https://developers.weixin.qq.com/miniprogram/dev/api/media/image/wx.chooseMessageFile.html)和[临时文件读取](https://developers.weixin.qq.com/miniprogram/dev/api/file/FileSystemManager.readFile.html)。

## 微信开发者工具

1. 在仓库根目录启动 `node src/product-server.mjs`，开发 API 默认监听 `127.0.0.1:4280`。本地开发实例支持注册账号。
2. 用微信开发者工具导入本目录 `miniprogram/`。选自己有权限的开发 AppID，或在工具支持时选测试项目。个人配置留在 `project.private.config.json`。
3. 使用本机回环 API 时，在开发者工具中仅为当前本地调试临时打开“不校验合法域名、TLS 版本及 HTTPS 证书”。`project.config.json` 保留正常校验。打开小程序，选无登录例子，或登录并建立测试家庭。会话凭据仅保留在运行内存，退出后由服务端撤销。
4. 本程序不会从手机访问开发电脑的回环服务。正式或体验版须在 `config.js` 配置经批准的专用 HTTPS 来源，并将同一来源登记为小程序合法 request 域名。开发回环地址在这些版本不会生效。

发布前需要完成平台账号／类目与隐私审核、受控微信会话接入、iOS／Android 真机读写与授权撤回回归、所需的媒体和订阅消息审核。现有登录使用产品账号，微信的 `wx.login` 与服务端会话交换未接生产凭据。产品工作台承担真实确认。未实测真实支付、商户权限、外部提醒或真实用户账号。

[微信项目配置文件](https://developers.weixin.qq.com/miniprogram/dev/devtools/projectconfig.html) · [微信网络与域名校验](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html) · [wx.request 请求与响应](https://developers.weixin.qq.com/miniprogram/dev/api/network/request/wx.request.html) · [微信登录与服务端会话](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/login.html)
