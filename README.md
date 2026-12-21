# dsh-session-title-link

DeepSeek Harness 的**会话链接**插件：地址栏带上 `?session=<会话ID>&title=<标题>`，复制到手机或另一台设备打开就直达该会话；会话标题栏有「复制会话链接」按钮；宿主工具 `session_link` 让模型在回复里直接给出可点击的会话链接。

## 链接长什么样

```text
https://<你的 DSH Web 地址>/?session=session-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx&title=复盘%20DSH%20链接插件
```

- `session` 决定打开哪个会话（打开时的唯一依据）。
- `title` 只是为了让人一眼看出链接指向哪里，标题以后改名不会让旧链接失效。
- 其他查询参数（例如启动时的 `?token=…`）和 `#fragment` 都原样保留，插件只增删 `session` / `title` 两个参数，并且只用 `replaceState`，不会污染浏览器的后退栈。

## 功能

1. **地址栏自动同步**：主视图显示哪个会话，地址栏就写入它的 `session` 和 `title`；切换会话或会话改名后自动更新。
2. **打开链接直达会话**：打开带 `?session=<id>` 的页面时，等会话目录加载完成后调用官方 `uiWorkspace.openSession()` 选中目标会话。目录还没就绪或目标暂未出现时每 200ms 重试，约 10 秒超时；找不到/打开失败时顶部显示可关闭提示（同时 `console.warn`），并在提示后把地址栏改回当前会话。
3. **自动定位目录**：链接打开目标会话后，把左侧其它工作区目录折叠起来，只展开目标会话所在目录（「按工作区树」模式下同时展开它的各级父目录），方便在打开了很多目录时一眼找到当前会话。可通过插件配置 `collapseOtherWorkspaces` 关闭（默认开启，见下方「配置」）。
4. **标题栏一键复制**：会话标题右侧新增复制图标按钮（悬停提示「复制会话链接」），点击复制当前会话的完整链接（含 `session` 和 `title`）；成功/失败都会在按钮旁短暂显示可见文字（并带 `role="status"`/`aria-live="polite"`），图标同步变 ✓ 或 !。
5. **模型侧工具 `session_link`**：
   - 不传参数：返回当前会话的链接；
   - 传 `sessionId`：返回指定会话的链接；
   - 传 `query`：搜索会话并返回最多 `limit`（默认 10，最多 20）条带链接的匹配结果。优先用会话全文索引（标题 + 消息内容）；当前部署关闭全文索引时自动退回按标题、cwd、会话 ID 的子串匹配，并在工具结果开头注明已降级。
   
   模型在回复里引用某个会话时，可以直接使用工具返回的 Markdown 链接或 URL。

## 配置

插件提供一个配置项（默认值见括号）：

| 配置项 | 默认 | 说明 |
|---|---|---|
| `collapseOtherWorkspaces` | `true` | 打开会话链接时，折叠左侧其它工作区目录，只展开当前会话所在目录（树模式下连同父目录）。设为 `false` 则保留各目录原来的展开状态。 |

在 profile 的 `cordis.patch.yml` 里覆盖即可：

```yaml
- id: session-title-link
  name: 'dsh-session-title-link'
  config:
    collapseOtherWorkspaces: false
```

## 安装

本地开发目录直接安装（当前 profile）：

```sh
dsh plugin --profile web add /absolute/path/to/dsh-session-title-link
```

或在 Web GUI 的 **Plugins → Add plugin** 里选择该目录。安装后刷新页面加载浏览器半边；若改了插件的宿主代码，等 HMR 下次 profile 重组或重启一次 `dsh web`。

## 与其它会话链接插件的区别

- 只使用**查询参数** `?session=&title=`，不写 `#fragment`，因此不会和 `dsh-url-router` 等 fragment 写者互相覆盖。
- 与只写 `session` 的插件相比，多同步了 `title`，并提供给模型用的 `session_link` 工具。

## 限制

- 会话链接只在同一台 DSH Host（同一份 `$DSH_HOME` 会话数据）上有效；会话 ID 是本地标识。
- 浏览器需要已持有该 DSH 的登录 cookie（用 `dsh web` 打印的带 `token` 的链接访问过一次即可）。
- 目标是已归档会话时，DSH 本身会在选中后清除它；本插件不会自动取消归档。
- 纯浏览器半边不依赖 Host 路由；工具半边需要 `webApp`、`sessionQuery`（Web profile 默认都有）。

## 开发与测试

```sh
node --test test/*.test.js
```
