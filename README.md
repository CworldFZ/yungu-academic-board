# 云谷学业看板 · Yungu Academic Board

一个**纯本地**的 Chrome 扩展：在 `https://task.yungu.org/#/studentCourse`（云谷课堂 · 学业进展）上点一下，就把页面里的数据汇总成一张看板 —— 每门课的雷达图、分项得分、与年级平均的差距、逐项作业和老师评语，还能导出 JSON / CSV。

> 非官方工具。所有数字都来自云谷课堂自己的接口，只在你的浏览器里整理，**不上传到任何服务器**。

---

## 下载

**方式一：下载 ZIP（推荐）**

1. 在本仓库页面，点右上角绿色的 **`Code`** 按钮 → **`Download ZIP`**。
2. 也可以到 [Releases](https://github.com/CworldFZ/yungu-academic-board/releases) 下载打包好的 `yungu-academic-board.zip`。
3. 解压，得到 `yungu-academic-board/` 文件夹（打开后能直接看到里面的 `manifest.json`）。

**方式二：git clone**

```bash
git clone https://github.com/CworldFZ/yungu-academic-board.git
```

---

## 用 Chrome（Google 扩展）打开

1. 打开 Chrome，地址栏输入 `chrome://extensions` 回车。
2. 右上角打开 **开发者模式**（Developer mode）。
3. 点左上角 **加载已解压的扩展程序**（Load unpacked）。
4. 选择解压出来的 `yungu-academic-board` 文件夹（选到里面能直接看到 `manifest.json` 的那一层）。
5. 回到浏览器，打开并登录 `https://task.yungu.org/#/studentCourse`。
6. 页面右下角会出现蓝色的「◈ 学业看板」按钮 —— 点它，看板就出来了。

> Edge 一样：`edge://extensions` → 开发者模式 → 加载解压的扩展。
> 安装不需要任何账号、服务器、API key，也不需要构建。

### 使用

- 点右下角「◈ 学业看板」→ 自动读取当前学期 → 看板出现。
- 顶部按钮：**刷新**、**导出 JSON**、**导出 CSV**、关闭（`Esc` 或点遮罩也能关）。
- 每门课底部的「逐项明细」可以展开，看每次作业 / 任务的分数和老师评语。

---

## 它显示什么

- **每门课一张雷达图**：维度 = 该课评价方案里的各项（PP1 / PP2 / 期中 / 作业 / 小测验……），同时画出「我的得分」和「年级平均」。
- **分项表格**：得分 / 满分、权重、档位（`Advanced [4]` 等）、年级平均、与年级平均的差。
- **出入点**（顶部三栏）：
  - **亮点**：高于年级平均最多的维度
  - **拖分点**：低于年级平均最多的维度
  - **丢分最多**：按权重折算后扣分最多的维度
- **过程数据**：出勤、任务提交率、按时提交率、教师确认率、逾期 / 未交 / 重做数量。
- **逐项明细**：每一条作业 / 任务的得分和老师评语。
- **导出**：JSON（完整数据）和 CSV（按维度一行一条，方便贴表格）。

---

## 数据从哪来

全部是 `task.yungu.org` 的**同源只读接口**（和「学业进展」页面自己调的是同一批）：

| 接口 | 用途 |
|---|---|
| `GET /api/currentUser` | 当前登录用户（学号 / 姓名） |
| `GET /api/homeSchool/currentSemesterId` | 当前学期 id |
| `GET /api/listCourseAndScoreBySemId` | 本学期课程列表 |
| `GET /api/comprehensivePerformance` | 每门课的等级、折算分、评价维度（雷达图数据） |
| `GET /api/studentInfoAndCourseScore` | 出勤、提交率、逾期等过程数据 |
| `GET /api/listEvaluationScoreByStuId` | 逐项作业 / 任务得分与评语 |
| `GET /api/listLearningOverview` | 难度、gradeRank（「超越同年级」） |

> 「学情总览」那张总雷达的数字在接口响应里是 RSA 加密串，本工具不破解，也不使用；只取同响应里的明文字段（难度、gradeRank、出勤等）。

---

## 隐私

- 只用你浏览器里已有的 `task.yungu.org` 登录态（同源 `fetch`，`credentials: include`），和在页面上点开「学业进展」是一样的。
- 没有后台服务、没有远程脚本、没有统计探针。所有计算都在页面内的 Shadow DOM 里。
- 不做持久化存储：关掉页面数据就没了；导出的文件保存在你本地。
- 请求都是只读 GET，不会改任何成绩或提交任何东西。
- 扩展申请的权限只有一条：`host_permissions: https://task.yungu.org/*`（用来把按钮放到页面上）。

---

## 已知限制

- 只显示当前学期。
- 期末 / PA 这些还没出分的维度不计入折算分（和学校页面一致，按已评分项的权重归一）；看板会单独列出「未出分权重」。
- 字段结构依赖学校接口（`comprehensivePerformance` 的 `categoryList` 等）。如果学校改版，可能需要跟着改。
- 只有 ≥3 个已出分维度才画雷达图；产品设计等只有 2 个维度时会改为提示看表格。
- 成绩以学校页面为准。这个工具只是把已经能拿到的数字整理得好看一点。

---

## 目录

```
manifest.json   扩展清单（MV3）
content.js      全部逻辑：读接口 + 汇总 + 雷达图 + 导出（零依赖，无构建）
popup.html      点扩展图标时的简短指引
icons/          图标 16 / 32 / 48 / 128
```

想改？直接改 `content.js`（纯 JS，不需要打包），在 `chrome://extensions` 里点一下扩展的刷新图标即可。

---

## 免责声明

个人做的小工具，与杭州云谷学校无关。用它读到的一切数据属于你自己，请只用来学习，不要分享别人的数据。

## License

MIT，见 [LICENSE](LICENSE)。
