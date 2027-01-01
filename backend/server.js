const express = require('express');
const http = require('http');
const cors = require('cors');
const { Server } = require('socket.io');
const Database = require('better-sqlite3');
const jwt = require('jsonwebtoken');

const app = express();
app.use(cors());
app.use(express.json());

const SECRET = 'pogoo-secret-change-me';
const db = new Database('pogoo.db');
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT, phone TEXT UNIQUE, role TEXT,
  vehicle_type TEXT, vehicle_no TEXT,
  wallet REAL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER, driver_id INTEGER,
  pickup TEXT, drop_loc TEXT,
  pickup_lat REAL, pickup_lng REAL, drop_lat REAL, drop_lng REAL,
  goods_type TEXT, vehicle_type TEXT,
  distance_km REAL, fare REAL, commission REAL, net_earning REAL,
  otp TEXT, status TEXT DEFAULT 'PENDING',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  started_at TEXT, completed_at TEXT
);
`);

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

function calcFare(km) {
  const fare = 50 + km * 24;
  return Math.round(fare / 5) * 5;
}

function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Home check
app.get('/', (req, res) => res.json({ status: 'Pogoo backend running' }));

// Register
app.post('/api/register', (req, res) => {
  const { name, phone, role, vehicle_type, vehicle_no } = req.body;
  try {
    const r = db.prepare(
      'INSERT INTO users (name, phone, role, vehicle_type, vehicle_no) VALUES (?,?,?,?,?)'
    ).run(name, phone, role, vehicle_type || null, vehicle_no || null);
    const user = db.prepare('SELECT * FROM users WHERE id=?').get(r.lastInsertRowid);
    const token = jwt.sign({ id: user.id, role: user.role }, SECRET);
    res.json({ user, token });
  } catch (e) {
    if (String(e).includes('UNIQUE')) {
      const user = db.prepare('SELECT * FROM users WHERE phone=?').get(phone);
      const token = jwt.sign({ id: user.id, role: user.role }, SECRET);
      return res.json({ user, token });
    }
    res.status(500).json({ error: e.message });
  }
});

// Login
app.post('/api/login', (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE phone=?').get(req.body.phone);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const token = jwt.sign({ id: user.id, role: user.role }, SECRET);
  res.json({ user, token });
});

function auth(req, res, next) {
  try {
    req.user = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Unauthorized' });
  }
}

// Create booking (Customer)
app.post('/api/bookings', auth, (req, res) => {
  const { pickup, drop, pickup_lat, pickup_lng, drop_lat, drop_lng,
          goods_type, vehicle_type, distance_km } = req.body;
  let km = distance_km;
  if (!km && pickup_lat && drop_lat) km = haversine(pickup_lat, pickup_lng, drop_lat, drop_lng);
  km = km || 10;
  const fare = calcFare(km);
  const commission = Math.round(fare * 0.18);
  const net = fare - commission;
  const r = db.prepare(`INSERT INTO bookings
    (customer_id, pickup, drop_loc, pickup_lat, pickup_lng, drop_lat, drop_lng,
     goods_type, vehicle_type, distance_km, fare, commission, net_earning)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(req.user.id, pickup, drop, pickup_lat || null, pickup_lng || null,
         drop_lat || null, drop_lng || null, goods_type || 'General',
         vehicle_type || 'Bike', km, fare, commission, net);
  const booking = db.prepare('SELECT * FROM bookings WHERE id=?').get(r.lastInsertRowid);
  io.emit('new:booking', booking);
  res.json(booking);
});

// Driver pending requests
app.get('/api/requests', auth, (req, res) => {
  const { vehicle_type } = req.query;
  let rows;
  if (vehicle_type) {
    rows = db.prepare(`SELECT b.*, u.name AS customer_name FROM bookings b
      JOIN users u ON u.id=b.customer_id
      WHERE b.status='PENDING' AND b.vehicle_type=? ORDER BY b.id DESC`).all(vehicle_type);
  } else {
    rows = db.prepare(`SELECT b.*, u.name AS customer_name FROM bookings b
      JOIN users u ON u.id=b.customer_id
      WHERE b.status='PENDING' ORDER BY b.id DESC`).all();
  }
  res.json(rows);
});

// Driver Accept -> Generate OTP
app.post('/api/bookings/:id/accept', auth, (req, res) => {
  const b = db.prepare('SELECT * FROM bookings WHERE id=?').get(req.params.id);
  if (!b) return res.status(404).json({ error: 'Not found' });
  if (b.status !== 'PENDING') return res.status(400).json({ error: 'Already taken' });
  const otp = String(Math.floor(1000 + Math.random() * 9000));
  db.prepare("UPDATE bookings SET driver_id=?, otp=?, status='ACCEPTED' WHERE id=?")
    .run(req.user.id, otp, b.id);
  const updated = db.prepare('SELECT * FROM bookings WHERE id=?').get(b.id);
  io.to('booking:' + b.id).emit('booking:accepted', updated);
  res.json(updated);
});

// Booking details (Customer OTP കാണാൻ)
app.get('/api/bookings/:id', auth, (req, res) => {
  const b = db.prepare('SELECT * FROM bookings WHERE id=?').get(req.params.id);
  if (!b) return res.status(404).json({ error: 'Not found' });
  res.json(b);
});

// Driver Verify OTP -> Start Trip
app.post('/api/bookings/:id/verify-otp', auth, (req, res) => {
  const b = db.prepare('SELECT * FROM bookings WHERE id=?').get(req.params.id);
  if (!b) return res.status(404).json({ error: 'Not found' });
  if (b.driver_id !== req.user.id) return res.status(403).json({ error: 'Not your booking' });
  if (b.otp !== String(req.body.otp)) return res.status(400).json({ error: 'Wrong OTP' });
  db.prepare("UPDATE bookings SET status='STARTED', started_at=CURRENT_TIMESTAMP WHERE id=?").run(b.id);
  const updated = db.prepare('SELECT * FROM bookings WHERE id=?').get(b.id);
  io.to('booking:' + b.id).emit('booking:started', updated);
  res.json(updated);
});

// Driver Complete Trip -> Wallet update
app.post('/api/bookings/:id/complete', auth, (req, res) => {
  const b = db.prepare('SELECT * FROM bookings WHERE id=?').get(req.params.id);
  if (!b) return res.status(404).json({ error: 'Not found' });
  if (b.driver_id !== req.user.id) return res.status(403).json({ error: 'Not your booking' });
  db.prepare("UPDATE bookings SET status='COMPLETED', completed_at=CURRENT_TIMESTAMP WHERE id=?").run(b.id);
  db.prepare('UPDATE users SET wallet = wallet + ? WHERE id=?').run(b.net_earning, req.user.id);
  const updated = db.prepare('SELECT * FROM bookings WHERE id=?').get(b.id);
  io.to('booking:' + b.id).emit('booking:completed', updated);
  res.json(updated);
});

// Lists
app.get('/api/bookings/customer/:id', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM bookings WHERE customer_id=? ORDER BY id DESC').all(req.params.id));
});

app.get('/api/bookings/driver/:id', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM bookings WHERE driver_id=? ORDER BY id DESC').all(req.params.id));
});

// Wallet
app.get('/api/wallet/:id', auth, (req, res) => {
  const u = db.prepare('SELECT id, name, phone, wallet FROM users WHERE id=?').get(req.params.id);
  const t = db.prepare(`SELECT COUNT(*) c, COALESCE(SUM(fare),0) collected,
    COALESCE(SUM(commission),0) commission FROM bookings
    WHERE driver_id=? AND status='COMPLETED' AND date(completed_at)=date('now')`).get(req.params.id);
  res.json({ wallet: u.wallet, tripsToday: t.c, collected: t.collected, commission: t.commission });
});

// Live location
app.post('/api/location', auth, (req, res) => {
  const { lat, lng, booking_id } = req.body;
  if (booking_id) io.to('booking:' + booking_id).emit('driver:location', { lat, lng });
  res.json({ ok: true });
});

io.on('connection', (socket) => {
  socket.on('join:booking', (id) => socket.join('booking:' + id));
  socket.on('join:drivers', () => socket.join('drivers'));
});

const PORT = process.env.PORT || 4000;
server.listen(PORT, () => console.log('Pogoo backend running on port ' + PORT));
