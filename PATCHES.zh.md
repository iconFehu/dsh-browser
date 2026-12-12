# 基于上游维护的浏览器增强版

首版基线为 `omdsh-dev/dsh-browser@305efcb`，移植来源为 `iconFehu/dsh-browser@51c6380`。工作区依赖 DSH `0.2.2-rc.5`、Node.js 24.9+ 和 pnpm 11.7.0。Chrome 最低版本 125。Firefox 沿用上游的基础权限，Chrome 调试器、下载及部分管理功能仅限 Chrome。

## 在本地试用

在本分支源码根目录用 PowerShell 执行以下命令。临时 DSH 目录将测试配置与日常配置分开。

```powershell
pnpm install --frozen-lockfile
pnpm run build
$env:DSH_HOME = Join-Path $env:TEMP ('dsh-browser-' + [Guid]::NewGuid().ToString('N'))
$bridge = (Resolve-Path packages/browser/bridge-browser).Path
pnpm exec dsh plugin --profile web add -w "@yuxianglin/dsh-bridge-browser@link:$bridge"
pnpm start
```

在 Chrome 的扩展程序页加载 `extensions/dsh-browser/dist`，打开普通网页的侧栏。若同时运行多个 DSH 实例，在设置中选择刚启动的实例。测试完成后终止服务并关闭该 PowerShell 窗口。

**必须配套使用本分支的 Bridge 和扩展才能获得全部能力。** Windows 离线安装器只部署 Chrome 扩展。使用已有 Desktop 宿主时，可用工具取决于其桥接插件。旧 Fork 的 `capability.call` 与当前的 `tool.call` 不兼容。远程安装和更新跟踪 `iconFehu/main`，本分支合入前请从本地源码构建。

## Windows 上试用 DSH NEXT

已验证的组合为 DSH NEXT 2.0.26-next、Bridge 0.0.7 和 Chrome 扩展 0.1.9。将 web 配置中的插件指向本分支构建的 Bridge，退出并重新启动 NEXT，然后在 Chrome 扩展程序页重新加载同版本扩展。

1. 在 NEXT 开启本机浏览器访问，选择「在浏览器中打开」。请在装有扩展的同一 Chrome 配置中保留这个已登录的本机网页标签页。
2. 在另一个普通网页打开扩展侧栏。设置中选择对应的 NEXT 实例，并在 Token 中填入本机 `~/.dsh/ext-bridge-token` 的内容。如果配置了独立的 Bridge 令牌，使用该令牌。不要将令牌或浏览器登录链接发到聊天里。
3. 保存后试着让助手列出标签页、读取当前网页标题并截图。关闭 NEXT 网页会断开连接，重新打开登录页并保持侧栏开启可恢复连接。重启 NEXT 后若端口变化，可重新检测实例。

构建后可运行 `pnpm run test:next`。默认读取 Windows 当前用户安装的 DSH NEXT，也可以用 `DSH_NEXT_DIR` 指定包含 `DSH NEXT.exe` 的目录。测试使用临时配置和单独的 Chromium，检查网页登录、令牌校验、重连、会话列表、侧栏和浏览器工具，不请求在线模型。

## 工具和权限

默认注册以下 8 个工具。需要原生工具时，在启动宿主前设置 `$env:DSH_BROWSER_TOOLS = 'native'`，或将插件配置 `capabilityTools` 设为 `false`。清除该环境变量并重启可恢复默认值，插件显式配置优先。

| 工具 | 用途 |
| --- | --- |
| `management` | 用 `namespace` 和 `method` 选择操作，参数放在 `args`。包括标签页、窗口、分组、书签、历史、下载和事件。 |
| `pageAssets` | 快照、文本、图片截图、资源清单和打包。 |
| `cdp` | 在受控 Chrome 标签页上使用调试器，支持按标签页维护连接。 |
| `viewport` | 设置和恢复模拟视口。 |
| `visibility` | 显示或最小化浏览器窗口。 |
| `browserAuth` | 由用户在页面完成登录，用户确认后返回状态。 |
| `botDetection` | 提示用户手动处理页面验证。 |
| `etherscan` | 在支持的代币页面读取近期转账记录。 |

Web Client 提供输入触发器服务时可用 `@` 选择多个标签页。每个会话保留成员集合和一个当前操作目标。先用 `management` 的 `tabs.list` 查看 ID，再用 `tabs.activate` 切换控制目标。需要切到前台时加 `activate: true`。关闭标签页时每次传一个 ID。

```json
{"namespace":"tabs","method":"click","args":{"selector":"#submit","frame":2}}
```

`pageAssets.screenshot` 使用上游截图授权及图片附件通道。CDP 的截图和 PDF 导出写入本地下载目录。CDP 开关与上游开发者工具授权相互独立，默认关闭。开启后可在受控页面执行脚本、模拟输入和读取网络数据。只在需要时打开。浏览历史、书签和下载记录默认要求授权。登录接管始终由用户确认。

## 跟随上游

Git 提交就是补丁集。保留一个可回退的分支，在单独的集成分支上重放。下面的命令从当前增强分支执行，要求工作区干净，且已配置指向 omdsh-dev 的 `upstream`。

```powershell
git fetch --no-tags upstream main
$base = git merge-base HEAD upstream/main
git log --reverse --oneline "$base..HEAD"
git switch -c "codex/sync-$(Get-Date -Format yyyyMMdd-HHmmss)"
git rebase --onto upstream/main $base
```

遇到冲突时先核对上游是否已提供对应能力。保留上游的协议解析、Host API、图片存储、输入层和会话管理。检查 `src/capabilities.ts` 中的方法映射、扩展后台的调度和授权、调试连接的释放时机，以及安装脚本的更新地址。解决冲突后使用 `git rebase --continue`，取消本次重放可用 `git rebase --abort`。

```powershell
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm test
pnpm build
pnpm run check:runtime
pnpm run test:smoke
pnpm run test:browser
pnpm run test:capabilities
pnpm run test:uninstall
pnpm run test:uninstall:ui
pnpm --filter dsh-browser-extension run build:firefox
./scripts/package-release.ps1
./scripts/test-installer.ps1 -BundleDirectory ./release
```

浏览器测试使用本地真实 DSH 和隔离的 Chromium 配置，无需模型密钥。可用 `CHROMIUM_PATH` 指定支持加载扩展的 Chromium。原生模式覆盖上游回归场景，增强模式验证默认工具注册、标签页选择接口、图片投影、跨站上传及 CDP 撤权。Windows 包和校验和写入 `release/`。发布前检查仓库根目录、扩展包及两份 manifest 的版本是否一致。
