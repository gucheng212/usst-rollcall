#!/usr/bin/env node
import { config, APP } from './config.mjs';
import { createServer } from './app.mjs';
import { session, changes } from './session.mjs';
import { monitor } from './monitor.mjs';
import { loadSettings } from './store.mjs';
import { log } from './logger.mjs';

const server = createServer();

server.on('error', (error) => {
  if (error?.code === 'EADDRINUSE') {
    log.error('app', `端口 ${config.port} 已被占用，请先关闭已在运行的助手，或用 PORT=其他端口 启动`);
    console.error(`\n  端口 ${config.port} 已被占用：可能已有一个助手实例在运行。\n  请先关闭它，或用环境变量 PORT 换一个端口，例如：set PORT=8620 && npm start\n`);
    process.exit(1);
  }
  log.error('app', `服务出错：${error?.message ?? error}`);
});

await session.init();

server.listen(config.port, config.host, async () => {
  const settings = await loadSettings();
  const url = `http://${config.host}:${config.port}`;
  log.info('app', `${APP.name} v${APP.version} 已启动 → ${url}`);
  console.log(`\n  ${APP.name} (${APP.nameEn}) v${APP.version}`);
  console.log(`  地址: ${url}`);
  console.log(`  登录态: ${session.loggedIn ? `已登录（${session.profile?.name ?? ''}）` : '未登录'}`);
  console.log(`  自动签到: ${settings.autoAnswer ? '已开启' : '已关闭'}`);
  console.log(`  数据目录: ${config.dataDir}\n`);

  if (process.env.USST_DESKTOP) console.log('USST_READY');
  if (session.loggedIn) {
    changes.emit('login');
    monitor.start().catch((error) => log.warn('app', `巡检启动失败：${error.message}`));
  }
});

const shutdown = async (signal) => {
  log.info('app', `收到 ${signal}，正在退出`);
  monitor.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (error) => log.error('app', `未捕获的 Promise 拒绝：${error?.message ?? error}`));
process.on('uncaughtException', (error) => log.error('app', `未捕获异常：${error?.message ?? error}`));
if(process.env.USST_DESKTOP){
  process.stdin.setEncoding('utf8');
  process.stdin.on('data',line=>{if(line.trim()==='exit')shutdown('desktop')});
  process.stdin.on('end',()=>shutdown('desktop'));
}
