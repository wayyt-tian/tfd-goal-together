---
name: goal-together-release
description: 发布、检查或回退目标共创台到 ubuntu@120.53.31.57，维护 goal.tywldx.ltd 的 HTTPS，并验收本项目镜像和统一身份。
---

# 目标共创台发布

先读 `AGENTS.md` 和 `deploy/production.json`。目标为 `ubuntu@120.53.31.57`、`https://goal.tywldx.ltd`、`/srv/goal-together`，应用仅监听 `127.0.0.1:4182`。用户明确要求发布时直接完成准备、执行和验收，不重复请求授权。创建或修改 skill 不等于发布授权。

## 发布命令

```sh
python3 .agents/skills/goal-together-release/scripts/release.py plan
python3 .agents/skills/goal-together-release/scripts/release.py check
python3 .agents/skills/goal-together-release/scripts/release.py deploy --execute
python3 .agents/skills/goal-together-release/scripts/release.py status
```

`deploy --execute` 调用同目录 `streaming.py`。部署只使用干净的已提交 HEAD、仓库 production.json 和系统 SSH 配置；自定义发布目标、引用和 SSH 参数须先扩展流式流程并测试。`plan` 不修改服务器；`check/status` 传输小型控制文件并在完成后删除临时目录。生产部署前核对 main、镜像架构及线上实际版本。

## 本地构建与存储

所有依赖安装、隔离数据库测试及应用镜像构建必须在开发机完成，禁止服务器构建镜像或安装应用依赖。镜像带项目归属及完整源码提交标签。

镜像在开发机 Docker 存储中管理。`docker image save` 经严格 SSH 直接送入远端 `docker image load`，两端禁止落地镜像 tar、压缩镜像包或业务全量快照。发送前从导出流验证镜像配置哈希，导入后比对镜像 ID、架构和源码标签；构建或传输失败不得切换应用。只向服务器传输小型发布控制脚本，不传完整源码树。

开发机 `.data/releases/<发布号>/` 仅保存镜像身份与测试、构建记录，不提交这些文件。Docker 镜像是回退材料，不运行会删除这些镜像的全局清理。旧版磁盘归档工具函数仅用于历史兼容测试，不能用于新的部署。

## 服务器边界

复用现有 Docker、Compose、唯一 NGINX 和 Certbot。只更新本项目 app，不重新创建 PostgreSQL、不重启其他服务。创浪岛和共创台共用 `goal-together-postgres-1` 实例，各业务库独立。发布脚本比较现有与候选 Compose 的 PostgreSQL、网络和卷定义，变化即拒绝；不删除历史卷。

共创台从服务器创浪岛私有配置读取已部署的统一身份密钥，写入共创台私有 runtime.env，禁止输出密钥或完整环境。创浪岛 origin 为 `https://gtm.tywldx.ltd`。密钥已有不同值则停止，不能隐式轮换。其他供应商密钥与其他应用不在本次范围。

SSH 必须批处理、公钥认证、严格主机校验，禁用密码、交互认证及转发。不得自动接受新主机指纹。禁止打印真实数据库 URL、会话、凭证、私钥或完整容器环境。

## 部署与验证

1. 确认发布授权、干净源码、目标、现有镜像、磁盘空间及无并发发布。50GB 小盘预算，最低预留4GiB，并核对镜像导入及数据库增长余量。服务器锁覆盖流式导入和切换。
2. 本机隔离容器执行完整 `npm test` 后构建镜像。发布工具变更额外运行 `python3 tests/test-release.py` 和 `python3 tests/test-streaming-release.py`，需要时执行浏览器回归。
3. 远端核验流式导入镜像。在旧应用仍运行时，以候选镜像内的备份工具将正式库归档流式分块写入同实例数据库，并通过 `pg_restore --file=/dev/null` 完整读取并校验流；不得保存 dump 文件。单份最多100MB、最多三份、创建时清理七天前归档，排除归档表递归备份。归档编号和大小写入发布记录。同实例归档不替代数据库平台异地灾备。
4. 保留旧镜像和环境，只更新 app。可能有短暂中断。验证本机及 HTTPS 的正式/演示 session、容器实际镜像 ID、版本及迁移；另外验收首页、静态资源、统一身份服务鉴权和创浪岛授权跳转，不创建正式虚构账号或业绩。
5. 若失败且迁移版本未变化，恢复旧 app 环境、Compose 和镜像并复验。迁移变化时保留候选容器、镜像和数据库归档，不自动恢复数据库或覆盖新增数据，报告实际状态。
6. 验证通过后先保存成功状态、回执和归档引用，再执行项目镜像清理。清理失败不回退健康服务。不得把健康检查代替尚未完成的业务验收；没有真实用户授权登录时注明未验证既有用户浏览器双向登录。

## 清理与回退

默认 `keep_images=1`，只逐个删除带本项目归属标签且没有任何容器引用的旧标签。流式发布不会仅凭历史归档字段认定本机存在恢复材料。旧镜像缺少已核验的回退材料时列入 `recovery_archive_pending` 并保留，不能伪造记录绕过保护。不能删除其他项目、基础镜像、停止容器、数据库、卷或未知文件。

禁止全局 prune、force 删除及 `compose down -v`。独立清理先验证当前镜像与成功记录、本机和 HTTPS 的两个模式，确认无其他发布或上传活动。清理结果分别报告 removed_images、skipped_images、recovery_archive_pending、cleanup_error 和剩余空间。数据库归档恢复按 `scripts/restore-backup.cjs` 先恢复到独立空库检查，不直接覆盖线上库。

## HTTPS

沿用已有可信证书和 certbot.timer。需要证书操作时使用原工具 `tls --execute --renewal-test`，详见 [运维说明](references/operations.md)。先验证 NGINX 再 reload，不在普通应用发布中改动其他域名或共享入口。

## 发布成功后的代码提交

发布成功后必须检查 Git diff，将本次相关代码、配置、文档、skill 和验收状态等剩余改动提交并推送到已授权分支。构建前先提交源码，保持镜像可追溯；发布后分别记录实际部署源码与仅文档收尾提交。不混入他人改动，不创建空提交，不提交密钥、runtime.env、归档、镜像、日志或截图。失败或暂停时如实保留状态，不宣称发布成功。
