const express = require('express');
const mineflayer = require('mineflayer');

const app = express();
const PORT = process.env.PORT || 3000;
app.get('/', (req, res) => res.send('AI Minecraft Builder is running'));
app.listen(PORT, () => console.log(`Web server on port ${PORT}`));

const MC_HOST = process.env.MC_HOST;
const MC_PORT = parseInt(process.env.MC_PORT || '25565', 10);
const MC_USERNAME = process.env.MC_USERNAME || 'AIBot';
const MC_VERSION = process.env.MC_VERSION || '1.21.1';
const OWNER_NAME = (process.env.OWNER_NAME || '').toLowerCase();

const HELI_API_KEY = process.env.HELI_API_KEY;
const HELI_MODEL = process.env.HELI_MODEL || 'GLM 5.3';
const HELI_BASE_URL = (process.env.HELI_BASE_URL || 'https://getheli.ru/v1').replace(/\/$/, '');
const HELI_URL = `${HELI_BASE_URL}/chat/completions`;

let bot;
let isBuilding = false;
const commandQueue = [];

function connectBot() {
  console.log(`Connecting to ${MC_HOST}:${MC_PORT} as ${MC_USERNAME}...`);
  bot = mineflayer.createBot({
    host: MC_HOST,
    port: MC_PORT,
    username: MC_USERNAME,
    version: MC_VERSION,
    auth: 'offline',
  });

  bot.once('spawn', () => {
    console.log('Bot spawned!');
    bot.chat(`/gamemode creative ${bot.username}`);
    bot.chat('ИИ-строитель на связи. Пиши: !ai <что построить> или !ai at X Y Z <что построить>');
    setInterval(() => {
      try {
        bot.setControlState('jump', true);
        setTimeout(() => bot.setControlState('jump', false), 300);
      } catch (e) {}
    }, 120000);
  });

  bot.on('chat', async (username, message) => {
    if (username === bot.username) return;
    if (OWNER_NAME && username.toLowerCase() !== OWNER_NAME) return;
    if (!message.startsWith('!ai ')) return;

    const raw = message.slice(4).trim();
    if (!raw) return;

    const atMatch = raw.match(/^at\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(.+)$/i);
    let prompt, target;

    if (atMatch) {
      target = {
        x: parseInt(atMatch[1], 10),
        y: parseInt(atMatch[2], 10),
        z: parseInt(atMatch[3], 10),
      };
      prompt = atMatch[4].trim();
    } else {
      prompt = raw;
    }

    if (isBuilding) bot.chat('Подожди, ещё строю. Запрос в очереди.');
    commandQueue.push({ username, prompt, target });
    processQueue();
  });

  bot.on('kicked', (reason) => {
    console.log('Kicked:', reason);
    setTimeout(connectBot, 30000);
  });
  bot.on('error', (err) => console.log('Bot error:', err.message));
  bot.on('end', () => {
    console.log('Disconnected. Reconnect in 30s...');
    setTimeout(connectBot, 30000);
  });
}

async function processQueue() {
  if (isBuilding || commandQueue.length === 0) return;
  isBuilding = true;
  try {
    await buildWithHeli(commandQueue.shift());
  } catch (e) {
    console.log('Build error:', e.message);
    bot.chat(`Ошибка: ${e.message.slice(0, 120)}`);
  }
  isBuilding = false;
  processQueue();
}

function getCardinal(yaw) {
  const deg = ((yaw * 180) / Math.PI) % 360;
  const d = (deg + 360) % 360;
  if (d >= 315 || d < 45) return 'юг (+Z)';
  if (d >= 45 && d < 135) return 'запад (-X)';
  if (d >= 135 && d < 225) return 'север (-Z)';
  return 'восток (+X)';
}

async function buildWithHeli({ username, prompt, target }) {
  if (!HELI_API_KEY) throw new Error('HELI_API_KEY не задан');

  const pos = bot.entity.position;
  const botX = Math.floor(pos.x);
  const botY = Math.floor(pos.y);
  const botZ = Math.floor(pos.z);
  const dir = getCardinal(bot.entity.yaw);

  const buildX = target ? target.x : botX;
  const buildY = target ? target.y : botY;
  const buildZ = target ? target.z : botZ;

  bot.chat(`Думаю... (${prompt.slice(0, 70)})`);

  const systemPrompt = `Ты — ИИ-строитель в Minecraft Java Edition 1.21.1.
Бот с OP-правами ставит блоки командами через чат.
Координаты бота: X=${botX}, Y=${botY}, Z=${botZ}. Смотрит на: ${dir}.
Целевая точка стройки: X=${buildX}, Y=${buildY}, Z=${buildZ}.
Правила:
1. Строй вокруг целевой точки. Не ставь блоки туда, где стоит бот.
2. Для расчистки используй /fill x1 y1 z1 x2 y2 z2 air.
3. Используй только команды Minecraft 1.21.1 Java: /setblock, /fill, /summon.
4. Запрещены любые другие команды (/kill, /tp, /op, /ban и т.д.).
5. Для редстоун-ловушек продумывай направление поршней, наблюдателей, репитеров, нажимных плит, раздатчиков, TNT и воронок.
6. Ответ — СТРОГО JSON-объект вида:
{"explanation":"краткое описание на русском","commands":["/fill ...","/setblock ..."]}
Без markdown. Максимум 60 команд.`;

  const response = await fetch(HELI_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${HELI_API_KEY}`,
    },
    body: JSON.stringify({
      model: HELI_MODEL,
      temperature: 0.2,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: prompt },
      ],
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Heli ${response.status}: ${text.slice(0, 120)}`);
  }

  const data = await response.json();
  let content = data.choices?.[0]?.message?.content || '';
  content = content.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();

  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('Heli вернул не JSON');

  const parsed = JSON.parse(content.slice(start, end + 1));
  const commands = Array.isArray(parsed.commands) ? parsed.commands : [];
  if (!commands.length) throw new Error('Heli не выдал команды');

  bot.chat(`Начинаю стройку (${commands.length} команд)...`);

  for (const cmd of commands) {
    if (typeof cmd !== 'string') continue;
    const clean = cmd.trim();
    if (!/^\/(setblock|fill|summon)\s+/i.test(clean)) continue;
    if (clean.length > 250) continue;
    bot.chat(clean);
    await new Promise((r) => setTimeout(r, 450));
  }

  bot.chat(`Готово! ${parsed.explanation || 'Постройка завершена.'}`);
}

if (!MC_HOST) {
  console.error('MC_HOST не задан!');
} else {
  connectBot();
}
