export type ExampleCategory = "examples" | "tutorial";

export interface TutorialStep {
  title: string;
  titleZh: string;
  body: string;
  bodyZh: string;
}

export interface ExampleDocument {
  id: string;
  title: string;
  titleZh: string;
  description: string;
  descriptionZh: string;
  fileName: string;
  language: string;
  category: ExampleCategory;
  text: string;
  tutorialSteps?: TutorialStep[];
}

export const EXAMPLE_PREVIEW_CHARS = 4000;

const API_RESPONSE = String.raw`{
  "id": "ord_1042",
  "status": "paid",
  "total": 129.5,
  "taxExempt": false,
  "verified": true,
  "coupon": null,
  "createdAt": "2024-06-18T09:30:00Z",
  "updatedAt": 1718703000000,
  "theme": {
    "primary": "#336699",
    "accent": "hsl(210, 50%, 40%)"
  },
  "callbackUrl": "https://api.example.com/webhooks/orders?id=ord_1042",
  "contact": "mailto:support@example.com",
  "avatar": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "sessionToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyXzQyIiwibmFtZSI6IkFkYSBMb3ZlbGFjZSIsImFkbWluIjp0cnVlLCJpYXQiOjE3MTg3MDMwMDB9.c2lnbmF0dXJlLWRlbW8",
  "greeting": "\u4f60\u597d, JSON4U",
  "items": [
    { "sku": "KB-01", "name": "Mechanical Keyboard", "qty": 1, "price": 99.5 },
    { "sku": "CB-02", "name": "USB-C Cable", "qty": 2, "price": 15 }
  ],
  "tags": ["priority", "api"],
  "shipping": {
    "method": "express",
    "etaDays": 2,
    "tracking": null
  },
  "metadata": {}
}`;

const YAML_CONFIG = `# Service configuration
service:
  name: json4u-api
  port: 8080
  debug: false
  allowedOrigins:
    - https://json4u.com
    - http://localhost:3000
  database:
    host: localhost
    port: 5432
    poolSize: 10
    ssl: true
  features:
    - name: examples
      enabled: true
    - name: compare
      enabled: true
  theme:
    primary: "#336699"
    accent: "hsl(210, 50%, 40%)"
`;

const TOML_MANIFEST = `# Package manifest
title = "json4u-widgets"
version = "0.3.0"
edition = "2024"
description = "A small collection of JSON utilities."

[dependencies]
serde = { version = "1.0", features = ["derive"] }
serde_json = "1.0"

[features]
default = ["pretty"]
pretty = []

[[bin]]
name = "json4u"
path = "src/main.rs"
args = ["--color", "--format"]
`;

const CSV_USERS = `id,name,email,role,active,note
1,"Ada Lovelace",ada@example.com,admin,true,"Pioneer, mathematician"
2,"Grace Hopper",grace@example.com,editor,true,"Compiler builder"
3,"Linus Torvalds",linus@example.com,viewer,false,"Kernel maintainer"
`;

const JSONL_EVENTS = `{"id":"evt_1","type":"order.created","at":"2024-06-18T09:30:00Z","amount":129.5,"nested":{"source":"api","retry":false}}
{"id":"evt_2","type":"order.paid","at":"2024-06-18T09:31:12Z","amount":129.5,"nested":{"source":"stripe","retry":false}}
{"id":"evt_3","type":"order.shipped","at":"2024-06-18T12:05:44Z","amount":129.5,"nested":{"source":"warehouse","retry":true,"note":null}}
`;

const MIXED_LOG = String.raw`2024-06-18T09:30:00Z INFO  server started {"port":8080,"env":"production","tls":true}
2024-06-18T09:30:05Z INFO  request received {"method":"GET","path":"/api/orders","status":200,"ms":12}
2024-06-18T09:30:07Z WARN  retrying upstream {"attempt":2,"url":"https://api.example.com/orders","session":"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyXzQyIiwibmFtZSI6IkFkYSBMb3ZlbGFjZSIsImFkbWluIjp0cnVlLCJpYXQiOjE3MTg3MDMwMDB9.c2lnbmF0dXJlLWRlbW8"}
2024-06-18T09:30:09Z ERROR timeout {"path":"/api/orders","timeoutMs":3000,"color":"#e11d48","retryAt":"2024-06-18T09:31:00Z"}`;

const PYTHON_CONFIG = `# Python dict config
config = {
    'service': 'json4u-worker',
    'port': 9000,
    'debug': False,
    'enabled': True,
    'owner': None,
    'retries': 3,
    'tags': ['queue', 'worker'],
    'nested': {
        'timeout': 30,
        'endpoint': 'https://api.example.com/jobs',
    },
}
`;

const JAVASCRIPT_CONFIG = `// JavaScript object config
const config = {
  name: 'json4u-web',
  port: 3000,
  production: false,
  verbose: true,
  theme: {
    primary: '#336699',
    accent: 'hsl(210, 50%, 40%)',
  },
  routes: ['/', '/editor', '/examples'],
  endpoint: "https://api.example.com/v1",
};

export default config;
`;

const UNICODE_CATALOG = String.raw`{
  "title": "\u4e2d\u6587\u793a\u4f8b / JSON4U",
  "languages": [
    { "code": "zh", "name": "\u4e2d\u6587", "greeting": "\u4f60\u597d\uff0c\u4e16\u754c" },
    { "code": "ja", "name": "\u65e5\u672c\u8a9e", "greeting": "\u3053\u3093\u306b\u3061\u306f" },
    { "code": "ko", "name": "\ud55c\uad6d\uc5b4", "greeting": "\uc548\ub155\ud558\uc138\uc694" }
  ],
  "emoji": "\u2728 \ud83d\ude80",
  "decodedHint": "中文示例 / JSON4U"
}`;

const SESSION_SNAPSHOT = String.raw`{
  "session": {
    "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyXzQyIiwibmFtZSI6IkFkYSBMb3ZlbGFjZSIsImFkbWluIjp0cnVlLCJpYXQiOjE3MTg3MDMwMDB9.c2lnbmF0dXJlLWRlbW8",
    "issuedAt": "2024-06-18T09:30:00Z",
    "expiresAt": 1718789400000,
    "location": "https://json4u.com/editor?ui=viewer&lang=json"
  },
  "profile": {
    "name": "Ada Lovelace",
    "email": "mailto:ada@example.com",
    "avatarColor": "#336699",
    "badges": ["early-access", "contributor"],
    "preferences": { "compact": false, "showPreview": true, "dashboard": null },
    "notes": "Base64 demo: SGVsbG8sIEpTT04gVUkhIQ=="
  }
}`;

const BROKEN_ORDER = `{
  "orderId": "A-1001",
  "items": [
    { "sku": "KB-01", "qty": 2 },
    { "sku": "CB-02", "qty": 1 },
  ],
  "rush": true,
}`;

const ORDERS_V1 = String.raw`{
  "orderId": "A-1001",
  "currency": "USD",
  "items": [
    { "sku": "KB-01", "qty": 2, "price": 99.5 },
    { "sku": "CB-02", "qty": 1, "price": 15 }
  ],
  "total": 214,
  "shipped": false,
  "coupon": null
}`;

const DEPLOY_YAML = `# Deployment manifest used by the yq tutorial
apiVersion: apps/v1
kind: Deployment
metadata:
  name: json4u-web
  labels:
    app: json4u
spec:
  replicas: 3
  containers:
    - name: web
      image: json4u/web:1.8.0
      ports:
        - containerPort: 3000
    - name: sidecar
      image: json4u/proxy:1.2.0
      ports:
        - containerPort: 8080
`;

export const TUTORIAL_STEPS: TutorialStep[] = [
  {
    title: "Format and diagnose",
    titleZh: "格式化与诊断",
    body: "Paste or open a document, then run Format. If the JSON is invalid, open the diagnostics list, jump to the first error, and preview a repair before applying it. Every apply is a normal undo step.",
    bodyZh: "打开或粘贴文档后运行「格式化」。如果 JSON 无效，打开诊断列表跳转到首个错误，先预览修复结果再应用；每次应用都会进入撤销历史。",
  },
  {
    title: "Explore graph, table and columns",
    titleZh: "使用图、表与列导航",
    body: "Switch to Graph to inspect nested structures, search for a key or value, and click a node to reveal it in the source. The Table and Columns views make arrays of records easy to scan.",
    bodyZh: "切换到「图」查看嵌套结构，搜索键或值并点击节点定位到源码；「表」与「列导航」视图适合浏览由记录组成的数组。",
  },
  {
    title: "Compare two versions",
    titleZh: "比较两个版本",
    body: "Open Compare and load or paste the second document on the right. Run the structural comparison to see added, removed and changed paths; fall back to text comparison when a side is not valid JSON.",
    bodyZh: "打开「比较」并在右侧载入或粘贴第二份文档，运行结构比较查看新增、删除和修改的路径；任一侧不是有效 JSON 时可回退到文本比较。",
  },
  {
    title: "Convert, search and extract",
    titleZh: "转换、搜索与提取",
    body: "Use Convert & tools to convert between JSON, YAML, TOML and CSV with a preview first. JSONL and mixed logs can be inspected line by line or extracted around the cursor without losing the source context.",
    bodyZh: "在「转换与工具」中先预览 JSON、YAML、TOML、CSV 之间的转换；JSONL 与混合日志可逐行检查，或在光标处提取 JSON 片段并保留原文上下文。",
  },
  {
    title: "AI assistant and yq",
    titleZh: "AI 助手与 yq",
    body: "Send the selection, current document or a plain instruction to the AI sidebar, then open a valid JSON reply in a new tab. For YAML, run local yq expressions and preview the result before applying it.",
    bodyZh: "可将选区、当前文档或纯指令发送到 AI 侧栏，并把有效的 JSON 回复在新标签打开。处理 YAML 时，可运行本地 yq 表达式并在应用前预览结果。",
  },
  {
    title: "Generate types",
    titleZh: "生成类型定义",
    body: "Open Type generation, pick one of the supported target languages, set the root type name, and inspect the generated definitions. Copy, save as a new file, or open the result in a new tab.",
    bodyZh: "打开「类型生成」，选择目标语言和根类型名，检查生成的类型定义，可复制、另存为新文件或在新标签中打开。",
  },
];

const TUTORIAL_REPAIR_STEPS: TutorialStep[] = [
  {
    title: "Find the syntax errors",
    titleZh: "定位语法错误",
    body: "This order contains trailing commas after the last item and after the rush field. Open Diagnostics and click the first error to jump to it in the source.",
    bodyZh: "这份订单在最后一个商品和 rush 字段后多了尾随逗号。打开「诊断」并点击第一条错误即可跳到源码位置。",
  },
  {
    title: "Preview and apply the repair",
    titleZh: "预览并应用修复",
    body: "Trigger Preview repair, review the before and after text, then apply. The document becomes valid JSON and the change can be undone with a single undo.",
    bodyZh: "点击「预览修复」，查看修改前后的文本后应用。文档会变为有效 JSON，且可以一步撤销。",
  },
  {
    title: "Inspect the result",
    titleZh: "检查修复结果",
    body: "Open the Graph view and the Document info dialog to verify the two items, the rush flag and the updated node counts.",
    bodyZh: "打开「图」视图和「文档信息」对话框，确认两个商品、rush 标记以及更新后的节点统计。",
  },
];

const TUTORIAL_COMPARE_STEPS: TutorialStep[] = [
  {
    title: "Load the baseline",
    titleZh: "载入基准文档",
    body: "Keep this v1 order on the left, then open Compare and paste the same text on the right. Rename total, change shipped to true and add a discount field.",
    bodyZh: "将这份 v1 订单保留在左侧，打开「比较」并把相同文本粘贴到右侧；修改 total、把 shipped 改为 true，并新增 discount 字段。",
  },
  {
    title: "Run the structural comparison",
    titleZh: "运行结构比较",
    body: "Run the comparison to see the changed paths. Reordering object keys alone should not report a difference, while array order changes do.",
    bodyZh: "运行比较查看发生变化的路径。仅调整对象键顺序不会报告差异，而数组顺序变化会被识别。",
  },
  {
    title: "Fall back to text when needed",
    titleZh: "必要时回退文本比较",
    body: "If one side becomes invalid JSON, switch to text comparison. The right-hand input is kept when you move on to another tool.",
    bodyZh: "如果任一侧变成无效 JSON，可切换到文本比较；切换到其他工具后右侧输入仍会保留。",
  },
];

const TUTORIAL_TOOLS_STEPS: TutorialStep[] = [
  {
    title: "Convert CSV to JSON",
    titleZh: "将 CSV 转为 JSON",
    body: "Open Convert & tools, choose CSV as the source and JSON as the output. The quoted note with a comma is parsed as a single field.",
    bodyZh: "打开「转换与工具」，来源选择 CSV、输出选择 JSON；带逗号的引号备注会被解析为同一个字段。",
  },
  {
    title: "Search and generate types",
    titleZh: "搜索并生成类型",
    body: "Open the JSON result in a new tab, then use Type generation with TypeScript and the root name User to produce an interface for each record.",
    bodyZh: "在新标签打开 JSON 结果，然后使用「类型生成」，选择 TypeScript 并将根类型命名为 User，为每条记录生成接口。",
  },
];

const TUTORIAL_YQ_STEPS: TutorialStep[] = [
  {
    title: "Query replicas",
    titleZh: "查询副本数",
    body: "Open Convert & tools, switch to the yq tab, load this YAML and run .spec.replicas to read the replica count.",
    bodyZh: "打开「转换与工具」并切换到 yq 标签，载入这段 YAML，运行 .spec.replicas 读取副本数。",
  },
  {
    title: "Inspect the first container",
    titleZh: "查看第一个容器",
    body: "Run .spec.containers[0] to preview the first container definition. Results are shown in a separate preview and never overwrite the source.",
    bodyZh: "运行 .spec.containers[0] 预览第一个容器定义；结果仅显示在独立预览中，不会覆盖源文档。",
  },
  {
    title: "List container names",
    titleZh: "列出容器名称",
    body: "Use the supported keys function or a direct path such as .spec.containers[1].image to keep exploring before applying any output.",
    bodyZh: "可使用支持的 keys 函数，或直接查询 .spec.containers[1].image，在应用任何输出前继续检查。",
  },
];

export const EXAMPLE_DOCUMENTS: ExampleDocument[] = [
  {
    id: "api-response",
    title: "API response",
    titleZh: "API 响应",
    description: "Nested order response with dates, colors, URLs, a data image, a JWT and Unicode escapes for trying value previews.",
    descriptionZh: "包含日期、颜色、URL、内嵌图片、JWT 与 Unicode 转义的嵌套订单响应，适合体验值预览。",
    fileName: "api-response.json",
    language: "json",
    category: "examples",
    text: API_RESPONSE,
  },
  {
    id: "yaml-config",
    title: "YAML service config",
    titleZh: "YAML 服务配置",
    description: "Service configuration with comments, nested mappings and lists.",
    descriptionZh: "包含注释、嵌套映射与列表的服务配置。",
    fileName: "config.yaml",
    language: "yaml",
    category: "examples",
    text: YAML_CONFIG,
  },
  {
    id: "toml-manifest",
    title: "TOML manifest",
    titleZh: "TOML 清单",
    description: "Package manifest using tables, inline tables and an array of tables.",
    descriptionZh: "使用表、内联表和表数组的包清单。",
    fileName: "manifest.toml",
    language: "toml",
    category: "examples",
    text: TOML_MANIFEST,
  },
  {
    id: "csv-users",
    title: "CSV users",
    titleZh: "CSV 用户列表",
    description: "User records with a quoted field containing a comma.",
    descriptionZh: "包含带逗号引号字段的用户记录。",
    fileName: "users.csv",
    language: "csv",
    category: "examples",
    text: CSV_USERS,
  },
  {
    id: "jsonl-events",
    title: "JSONL event log",
    titleZh: "JSONL 事件日志",
    description: "Three JSON Lines events ready for record-by-record viewing.",
    descriptionZh: "三行 JSONL 事件记录，适合逐条查看。",
    fileName: "events.jsonl",
    language: "jsonl",
    category: "examples",
    text: JSONL_EVENTS,
  },
  {
    id: "mixed-log",
    title: "Mixed application log",
    titleZh: "混合应用日志",
    description: "Timestamped log lines with embedded JSON fragments for extraction previews.",
    descriptionZh: "带时间戳并内嵌 JSON 片段的日志，可用于提取预览。",
    fileName: "app.log",
    language: "plaintext",
    category: "examples",
    text: MIXED_LOG,
  },
  {
    id: "python-config",
    title: "Python dict config",
    titleZh: "Python 字典配置",
    description: "Python dictionary using single quotes, True, False and None.",
    descriptionZh: "使用单引号、True、False 与 None 的 Python 字典配置。",
    fileName: "config.py",
    language: "python",
    category: "examples",
    text: PYTHON_CONFIG,
  },
  {
    id: "javascript-config",
    title: "JavaScript object config",
    titleZh: "JavaScript 对象配置",
    description: "JavaScript module with unquoted keys and single-quoted strings.",
    descriptionZh: "使用未加引号键名与单引号字符串的 JavaScript 模块。",
    fileName: "config.js",
    language: "javascript",
    category: "examples",
    text: JAVASCRIPT_CONFIG,
  },
  {
    id: "unicode-catalog",
    title: "Unicode catalog",
    titleZh: "Unicode 示例",
    description: "Escaped Chinese, Japanese, Korean and emoji strings for Unicode previews.",
    descriptionZh: "包含中文、日文、韩文与 emoji 转义字符串，适合体验 Unicode 预览。",
    fileName: "catalog.json",
    language: "json",
    category: "examples",
    text: UNICODE_CATALOG,
  },
  {
    id: "session-snapshot",
    title: "Session snapshot",
    titleZh: "会话快照",
    description: "Session object combining a JWT, ISO date, epoch milliseconds, mailto and Base64.",
    descriptionZh: "组合 JWT、ISO 日期、毫秒时间戳、mailto 和 Base64 的会话对象。",
    fileName: "session.json",
    language: "json",
    category: "examples",
    text: SESSION_SNAPSHOT,
  },
  {
    id: "tutorial-repair",
    title: "Repair invalid JSON",
    titleZh: "修复无效 JSON",
    description: "Guided tutorial: locate trailing commas, preview a repair and verify the result.",
    descriptionZh: "引导教程：定位尾随逗号、预览修复并检查结果。",
    fileName: "broken-order.json",
    language: "json",
    category: "tutorial",
    text: BROKEN_ORDER,
    tutorialSteps: TUTORIAL_REPAIR_STEPS,
  },
  {
    id: "tutorial-compare",
    title: "Compare two versions",
    titleZh: "比较两个版本",
    description: "Guided tutorial: compare an order baseline with an edited copy.",
    descriptionZh: "引导教程：将订单基准文档与修改后的副本进行比较。",
    fileName: "orders-v1.json",
    language: "json",
    category: "tutorial",
    text: ORDERS_V1,
    tutorialSteps: TUTORIAL_COMPARE_STEPS,
  },
  {
    id: "tutorial-tools",
    title: "Convert CSV and generate types",
    titleZh: "转换 CSV 并生成类型",
    description: "Guided tutorial: turn CSV rows into JSON and generate a TypeScript interface.",
    descriptionZh: "引导教程：把 CSV 行转换为 JSON 并生成 TypeScript 接口。",
    fileName: "users-export.csv",
    language: "csv",
    category: "tutorial",
    text: CSV_USERS,
    tutorialSteps: TUTORIAL_TOOLS_STEPS,
  },
  {
    id: "tutorial-yq",
    title: "Query YAML with yq",
    titleZh: "使用 yq 查询 YAML",
    description: "Guided tutorial: run local yq expressions against a deployment manifest.",
    descriptionZh: "引导教程：对部署清单运行本地 yq 表达式。",
    fileName: "deploy.yaml",
    language: "yaml",
    category: "tutorial",
    text: DEPLOY_YAML,
    tutorialSteps: TUTORIAL_YQ_STEPS,
  },
];

export function findExample(id: string): ExampleDocument | undefined {
  return EXAMPLE_DOCUMENTS.find((example) => example.id === id);
}

export function getTutorialSteps(example?: string | ExampleDocument | null): TutorialStep[] {
  if (!example) return TUTORIAL_STEPS;
  const doc = typeof example === "string" ? findExample(example) : example;
  return doc?.tutorialSteps && doc.tutorialSteps.length > 0 ? doc.tutorialSteps : TUTORIAL_STEPS;
}

export function previewExampleText(
  text: string,
  maxChars: number = EXAMPLE_PREVIEW_CHARS,
): { text: string; truncated: boolean } {
  const limit = Math.max(0, maxChars);
  if (text.length <= limit) return { text, truncated: false };
  return { text: `${text.slice(0, limit)}\n…`, truncated: true };
}

export function examplesByCategory(category: ExampleCategory): ExampleDocument[] {
  return EXAMPLE_DOCUMENTS.filter((example) => example.category === category);
}
