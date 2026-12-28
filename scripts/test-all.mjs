/**
 * 一次性跑完全部单测。
 *
 * 为什么不直接 `node --test`：本机（以及一些受限的 Windows 环境）下
 * `node --test` 需要派生（spawn）子进程，命名管道被禁时会报 `Error: spawn EPERM`。
 * 直接在同一个进程里 import 各测试文件，node:test 会在进程退出前自动执行并汇总。
 */
import {mkdtemp} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
process.env.USST_DATA_DIR=await mkdtemp(join(tmpdir(),'usst-v2-tests-'));
for(const name of ['endpoints','httpx','util','ui','monitor','logs','v2'])await import('../test/'+name+'.test.mjs');
