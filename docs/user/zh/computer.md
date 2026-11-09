# 在电脑上使用：nucleo

**nucleo** 是一个运行在电脑上（Windows、macOS、Linux）的命令行工具，通过网络处理设备上的文件：列出、双向复制、保持文件夹同步、移动、删除到回收站、搜索、查看实时变化。它还能让电脑上的 AI 助手在你设定的范围内处理设备上的文件。

## 需要准备

- 电脑上安装 Node.js 20.10 或更高版本，然后安装 nucleo 软件包：`npm install -g nucleoos-cli-<版本>.tgz`。
- 电脑和设备连接在同一个网络中。

## 只需连接一次

- `nucleo discover` 列出它在网络中找到的设备（`--scan` 会搜索得更彻底）。
- `nucleo connect <地址>` 用新浏览器要求输入的同一个 6 位 PIN 码配对这台电脑。在有账户的设备上，它会改为询问你的用户名和密码。设备会被记住：之后的命令不再需要地址。
- `nucleo doctor` 检查所有环节：连接、访问权限、空间、写入并读回一个测试文件、速度。
- 请在你信任的网络中使用：通过 `http://` 连接时，PIN 码、密码和文件都以未加密的方式传输，与浏览器相同。`nucleo logout` 会结束这台电脑上的会话。

## 日常命令

- `nucleo ls Pictures` 列出一个文件夹；不以 `/` 开头的路径从你的文件（`/data`）开始。
- `nucleo put report.pdf Documents/` 复制到设备，`nucleo get Documents/report.pdf` 复制到电脑；整个文件夹加 `-r`。中断的下载会从停下的地方继续。
- `nucleo sync ./music :Music` 让设备上的文件夹与电脑上的一致（反方向也可以）。加上 `--delete` 时，源中已不存在的内容会被移到一个 `.nucleo-removed-…` 文件夹中，绝不会被删掉。
- `nucleo rm Pictures/old.jpg` 将文件移到回收站；`nucleo trash ls` 和 `nucleo trash restore 1` 可以把它找回来。
- `nucleo find '*.jpg'`、`nucleo du`、`nucleo df`、`nucleo watch Documents`。
- `nucleo help` 列出所有命令，`nucleo help <命令>` 显示它的选项和示例。

已经存在的文件不会在未经询问的情况下被替换。回收站保留 20 项：如果一次删除会让最早的一项被永久删除，nucleo 会先询问。系统自身的文件（`/data` 之外）不会被改动，除非你加上 `--system`。

## AI 助手

`nucleo mcp` 让支持 Model Context Protocol 的 AI 助手可以使用设备上的文件（例如 `claude mcp add nucleo -- nucleo mcp`）。默认情况下，助手：

- 只能在你的文件（`/data`）中工作，或在你用 `--root` 指定的文件夹中工作；
- 不会永久丢失任何内容：它删除或替换的文件会进入回收站，回收站满时操作会被拒绝；
- 永远看不到 PIN 码或密码，也不能访问电脑上的文件，除非你用 `--local-root` 为它指定一个文件夹。

`--read-only` 只允许它读取和搜索。
