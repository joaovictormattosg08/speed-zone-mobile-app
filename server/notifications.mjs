import { randomUUID } from 'node:crypto';

export function setupNotifications(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL, target TEXT NOT NULL, created_at TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, created_at);
    CREATE TABLE IF NOT EXISTS push_devices (device_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), token TEXT NOT NULL UNIQUE, updated_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS push_devices_user ON push_devices(user_id);
    CREATE TABLE IF NOT EXISTS stock_watches (user_id TEXT NOT NULL REFERENCES users(id), product_id TEXT NOT NULL, PRIMARY KEY(user_id, product_id));`);
  if (!db.prepare('PRAGMA table_info(stock_watches)').all().some(column => column.name === 'device_id')) {
    db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE stock_watches RENAME TO stock_watches_legacy;
      CREATE TABLE stock_watches (user_id TEXT NOT NULL REFERENCES users(id), device_id TEXT NOT NULL, product_id TEXT NOT NULL, PRIMARY KEY(user_id, device_id, product_id));
      INSERT INTO stock_watches SELECT user_id, 'legacy', product_id FROM stock_watches_legacy;
      DROP TABLE stock_watches_legacy;
      COMMIT;`);
  }
}
export function registerPushDevice(db, userId, deviceId, token) {
  if (typeof deviceId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(deviceId)) throw Object.assign(new Error('Aparelho inválido.'), { status: 400 });
  if (typeof token !== 'string' || !/^ExponentPushToken\[[\w-]+\]$|^ExpoPushToken\[[\w-]+\]$/.test(token)) throw Object.assign(new Error('Token push inválido.'), { status: 400 });
  db.prepare('DELETE FROM push_devices WHERE token = ? OR device_id = ?').run(token, deviceId);
  db.prepare('INSERT INTO push_devices VALUES (?, ?, ?, ?)').run(deviceId, userId, token, new Date().toISOString());
}
export function unregisterPushDevice(db, userId, deviceId) {
  db.prepare('DELETE FROM push_devices WHERE user_id = ? AND device_id = ?').run(userId, deviceId);
}
export async function sendPush(db, userId, title, orderId, deviceId) {
  const devices = deviceId
    ? db.prepare('SELECT token FROM push_devices WHERE user_id = ? AND device_id = ?').all(userId, deviceId)
    : db.prepare('SELECT token FROM push_devices WHERE user_id = ?').all(userId);
  if (!devices.length) return { registered: 0, accepted: 0 };
  const messages = devices.map(({ token }) => ({ to: token, title, body: `Acompanhe seu pedido #${orderId} no SpeedZone.`, sound: 'default', channelId: 'orders', data: { orderId } }));
  const response = await fetch('https://exp.host/--/api/v2/push/send', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(messages), signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Expo Push respondeu HTTP ${response.status}`);
  const payload = await response.json();
  const tickets = Array.isArray(payload.data) ? payload.data : [payload.data];
  let accepted = 0;
  let errorCode = 'UnknownError';
  for (const [index, ticket] of tickets.entries()) {
    if (ticket?.status === 'ok') accepted++;
    else {
      const code = ticket?.details?.error || payload.errors?.[0]?.code;
      errorCode = typeof code === 'string' && /^[A-Za-z0-9_]{1,80}$/.test(code) ? code : 'UnknownError';
      if (ticket?.details?.error === 'DeviceNotRegistered') db.prepare('DELETE FROM push_devices WHERE token = ?').run(devices[index].token);
      console.error('Push rejeitado:', ticket?.details?.error || ticket?.message || 'erro desconhecido');
    }
  }
  return { registered: devices.length, accepted, errorCode: accepted ? null : errorCode };
}
const insert = (db, id, user, title, target, at) => db.prepare('INSERT OR IGNORE INTO notifications (id, user_id, title, target, created_at) VALUES (?, ?, ?, ?, ?)').run(id, user, title, target, at);

// Called at the stock mutation, including order cancellation, so changes while offline are retained.
export function notifyRestock(db, previous, product) {
  if (!previous || previous.stock > 0 || product.stock <= 0 || !product.published || product.archived) return;
  const event = randomUUID();
  for (const watch of db.prepare('SELECT DISTINCT user_id FROM stock_watches WHERE product_id = ?').all(product.id)) {
    insert(db, `${event}:${watch.user_id}`, watch.user_id, `${product.name} voltou ao estoque`, `/product/${encodeURIComponent(product.id)}`, new Date().toISOString());
  }
}

export function syncNotifications(db, userId, favorites, deviceId = 'legacy') {
  if (!Array.isArray(favorites) || favorites.length > 5000 || favorites.some(id => typeof id !== 'string' || id.length > 100)) throw Object.assign(new Error('Favoritos inválidos.'), { status: 400 });
  if (typeof deviceId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(deviceId)) throw Object.assign(new Error('Aparelho inválido.'), { status: 400 });
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM stock_watches WHERE user_id = ? AND device_id = ?').run(userId, deviceId);
    for (const id of new Set(favorites)) {
      // Transfer pre-upgrade subscriptions only when this device actually has that favorite.
      if (deviceId !== 'legacy') db.prepare("DELETE FROM stock_watches WHERE user_id = ? AND device_id = 'legacy' AND product_id = ?").run(userId, id);
      db.prepare('INSERT INTO stock_watches VALUES (?, ?, ?)').run(userId, deviceId, id);
    }
    const labels = { pending: 'Pendente', confirmed: 'Confirmado', processing: 'Em preparação', transit: 'Enviado', delivered: 'Entregue', cancelled: 'Cancelado' };
    for (const row of db.prepare('SELECT id, payload FROM orders WHERE user_id = ?').all(userId)) {
      const order = JSON.parse(row.payload);
      for (const [index, event] of (order.statusHistory || []).entries()) {
        insert(db, `order:${row.id}:${index}`, userId, `Pedido #${row.id}: ${labels[event.to] || event.to}`, `/order/${encodeURIComponent(row.id)}`, event.at);
      }
    }
    for (const row of db.prepare('SELECT id, payload FROM support_tickets WHERE user_id = ?').all(userId)) {
      for (const message of JSON.parse(row.payload).messages || []) {
        if (message.author === 'team') insert(db, `support:${row.id}:${message.id}`, userId, `A equipe respondeu ao chamado #${row.id}`, `/support-ticket/${encodeURIComponent(row.id)}`, message.createdAt);
      }
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return db.prepare('SELECT id, title, target, created_at AS createdAt, read FROM notifications WHERE user_id = ? AND (read = 0 OR id IN (SELECT id FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 200)) ORDER BY created_at DESC, id DESC').all(userId, userId).map(item => ({ ...item, read: !!item.read }));
}

export function readNotifications(db, userId, id) {
  if (typeof id !== 'string' || id.length > 300) throw Object.assign(new Error('Aviso inválido.'), { status: 400 });
  if (id === 'all') db.prepare('UPDATE notifications SET read = 1 WHERE user_id = ?').run(userId);
  else db.prepare('UPDATE notifications SET read = 1 WHERE user_id = ? AND id = ?').run(userId, id);
}
