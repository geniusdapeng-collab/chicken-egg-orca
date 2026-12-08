import { readFile } from "node:fs/promises";
import { summarizeTransferReceipts } from "../src/transfer-study.mjs";

const files = process.argv.slice(2);
if (!files.length) {
  console.error("请提供一个或多个参与者主动分享的本机匿名回执。");
  process.exitCode = 1;
} else {
  const receipts = [];
  for (const file of files) {
    try {
      const receipt = JSON.parse(await readFile(file, "utf8"));
      receipts.push(receipt);
    } catch (error) {
      console.error(file + " 读取失败，" + error.message);
      process.exitCode = 1;
    }
  }
  if (receipts.length) {
    const report = summarizeTransferReceipts(receipts);
    if (report.invalid) process.exitCode = 1;
    console.log(JSON.stringify(report, null, 2));
  }
}
