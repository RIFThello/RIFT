#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import { createRiftServer } from './app.js';
import { MATCH, MODES, clamp } from '../shared/defs.js';

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '0.0.0.0';

// Optional development/test overrides. Normal play always uses the 20-kill,
// 5-minute rules from shared/defs.js.
if (process.env.RIFT_TARGET_KILLS) {
  const value = clamp(Number(process.env.RIFT_TARGET_KILLS) || MATCH.targetKills, 1, 100);
  MATCH.targetKills = value;
  for (const mode of Object.values(MODES)) mode.targetKills = value;
}
if (process.env.RIFT_DURATION) {
  const value = clamp(Number(process.env.RIFT_DURATION) || MATCH.duration, 10, 3600);
  MATCH.duration = value;
  for (const mode of Object.values(MODES)) mode.duration = value;
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}

try {
  // Matchmaking / invitation timings can be shortened on a test server without
  // touching the production defaults (5-minute / 1-minute countdowns).
  const queueSlowMs = Number(process.env.RIFT_QUEUE_SLOW_MS) || undefined;
  const queueFastMs = Number(process.env.RIFT_QUEUE_FAST_MS) || undefined;
  const friendInviteTtlMs = Number(process.env.RIFT_INVITE_TTL_MS) || undefined;
  const handle = await createRiftServer({ port, host, quiet: true, queueSlowMs, queueFastMs, friendInviteTtlMs });
  // Embedded/launcher front-ends can ask the server to advertise the actual
  // listening port (it may differ from PORT when the default port is busy).
  if (process.env.RIFT_PORT_FILE) {
    try {
      fs.writeFileSync(process.env.RIFT_PORT_FILE, String(handle.port), 'utf8');
    } catch (err) {
      console.error(`无法写入端口文件 ${process.env.RIFT_PORT_FILE}：`, err);
    }
  }
  console.log('');
  console.log('  ██████  ██ ███████ ████████');
  console.log('  ██   ██ ██ ██         ██');
  console.log('  ██████  ██ █████      ██      RIFT / 裂境');
  console.log('  ██   ██ ██ ██         ██      极简 3D 在线枪战');
  console.log('  ██   ██ ██ ██         ██');
  console.log('');
  console.log(`  ➜ 本机游玩     http://localhost:${handle.port}`);
  for (const ip of lanAddresses()) {
    console.log(`  ➜ 局域网联机   http://${ip}:${handle.port}`);
  }
  if (process.env.RIFT_PUBLIC_URL) {
    console.log(`  ➜ 公网地址     ${process.env.RIFT_PUBLIC_URL}`);
  }
  console.log('');
  console.log('  联机提示：同一局域网可直接输入 5 位房间号进入房主服务器；好友之间可用 8 位 UID 添加（局域网内自动查找），同服后即可约战 1V1。');
  console.log('  跨公网联机：将本服务部署到公网服务器，或用隧道工具映射本机端口。');
  console.log(`  账号数据保存在 ${process.env.RIFT_ACCOUNT_FILE || 'server/data/accounts.json'}（可用 RIFT_ACCOUNT_FILE 修改）。`);
  if (!process.env.RIFT_SMS_WEBHOOK_URL) {
    console.log('  短信提示：未配置 RIFT_SMS_WEBHOOK_URL，绑定手机号时验证码为演示模式（直接显示在页面上）。');
  }
  console.log('  按 Ctrl+C 停止服务器。');
  console.log('');

  const shutdown = async () => {
    console.log('\n正在关闭服务器…');
    await handle.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} catch (err) {
  console.error('服务器启动失败：', err);
  process.exit(1);
}
