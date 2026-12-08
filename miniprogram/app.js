const { createApi, platformOrigin } = require("./lib/api");

App({
  onLaunch() {
    let origin = "";
    try {
      const release = wx.getAccountInfoSync().miniProgram.envVersion !== "develop";
      origin = platformOrigin(release);
    } catch (error) {
      this.startupMessage = "无法识别当前微信环境";
    }
    this.api = createApi(wx, origin);
  },
});
