import { resolve } from "node:path";
import { createProduct } from "./product-server.mjs";

const port = Number(process.argv[2] ?? 4281);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new RangeError("端口必须在 1 至 65535 之间");
}
const home = resolve(process.env.DATA_DIR ?? ".local-orca");
const { server } = createProduct({
  database: { product: resolve(home, "demo-game.sqlite"), finance: resolve(home, "demo-finance.sqlite") },
});
server.listen(port, "127.0.0.1", () => console.log("小鸡下蛋试玩：http://127.0.0.1:" + port));
