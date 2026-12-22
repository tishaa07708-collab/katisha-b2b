const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const mysql = require("mysql2/promise");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const PDFDocument = require("pdfkit");
const rateLimit = require("express-rate-limit");
const cors = require("cors");
const multer = require("multer");
const path = require("path");
require("dotenv").config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

// à¦‡à¦®à§‡à¦œ à¦†à¦ªà¦²à§‹à¦¡ à¦•à¦¨à¦«à¦¿à¦—à¦¾à¦°à§‡à¦¶à¦¨ (Multer)
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, "public/uploads/");
  },
  filename: function (req, file, cb) {
    cb(null, "lot_" + Date.now() + path.extname(file.originalname));
  },
});
const upload = multer({ storage: storage });

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  message: { error: "Too many requests, please try again later." },
});
app.use("/api/", limiter);

let pool;

async function initDatabase() {
  const tempConn = await mysql.createConnection({ allowPublicKeyRetrieval: true, ssl: { rejectUnauthorized: false },
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    port: process.env.DB_PORT || 3306, password: process.env.DB_PASSWORD,
  });
  await tempConn.query(
    "CREATE DATABASE IF NOT EXISTS " + process.env.DB_NAME + "",
  );
  await tempConn.end();

  pool = mysql.createPool({ allowPublicKeyRetrieval: true, ssl: { rejectUnauthorized: false },
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    port: process.env.DB_PORT || 3306, password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME, allowPublicKeyRetrieval: true, ssl: { rejectUnauthorized: false },
    waitForConnections: true,
    connectionLimit: 10,
  });

  await pool.query(
    "CREATE TABLE IF NOT EXISTS users (" +
      "user_id INT AUTO_INCREMENT PRIMARY KEY," +
      "name VARCHAR(100) NOT NULL," +
      "email VARCHAR(100) UNIQUE NOT NULL," +
      "password_hash VARCHAR(255) NOT NULL," +
     "role VARCHAR(50) NOT NULL," +
      "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
  );

  await pool.query(
    "CREATE TABLE IF NOT EXISTS suppliers (" +
      "supplier_id INT AUTO_INCREMENT PRIMARY KEY," +
      "user_id INT UNIQUE," +
      "company_name VARCHAR(150) NOT NULL," +
      "virtual_code VARCHAR(50) NOT NULL," +
      "FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE)",
  );

  await pool.query(
    "CREATE TABLE IF NOT EXISTS product_lots (" +
      "lot_id INT AUTO_INCREMENT PRIMARY KEY," +
      "supplier_id INT," +
      "title VARCHAR(200) NOT NULL," +
      "category VARCHAR(100)," +
      "total_quantity INT NOT NULL," +
      "price_per_unit DECIMAL(10, 2) NOT NULL," +
      'stock_condition ENUM("excess", "deadstock", "surplus") NOT NULL,' +
      "image_url VARCHAR(255) DEFAULT NULL," +
      'status ENUM("available", "sold") DEFAULT "available",' +
      "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP," +
      "FOREIGN KEY (supplier_id) REFERENCES suppliers(supplier_id) ON DELETE CASCADE)",
  );

  // à¦ªà§à¦°à§‹à¦¨à§‹ à¦Ÿà§‡à¦¬à¦¿à¦²à§‡ image_url à¦•à¦²à¦¾à¦® à¦¨à¦¾ à¦¥à¦¾à¦•à¦²à§‡ à¦…à¦Ÿà§‹ à¦¯à§‹à¦— à¦•à¦°à¦¾
  try {
    await pool.query(
      "ALTER TABLE product_lots ADD COLUMN image_url VARCHAR(255) DEFAULT NULL",
    );
  } catch (e) {}

  await pool.query(
    "CREATE TABLE IF NOT EXISTS orders (" +
      "order_id INT AUTO_INCREMENT PRIMARY KEY," +
      "lot_id INT," +
      "buyer_id INT," +
      "quantity INT NOT NULL," +
      "total_amount DECIMAL(10, 2) NOT NULL," +
      "platform_fee DECIMAL(10, 2) DEFAULT 0," +
      "vat_amount DECIMAL(10, 2) DEFAULT 0," +
      "supplier_payout DECIMAL(10, 2) DEFAULT 0," +
      "current_lat VARCHAR(50)," +
      "current_lng VARCHAR(50)," +
      'status ENUM("pending", "escrow_active", "shipped", "completed") DEFAULT "pending",' +
      "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP," +
      "FOREIGN KEY (lot_id) REFERENCES product_lots(lot_id)," +
      "FOREIGN KEY (buyer_id) REFERENCES users(user_id))",
  );

  await pool.query(
    "CREATE TABLE IF NOT EXISTS messages (" +
      "message_id INT AUTO_INCREMENT PRIMARY KEY," +
      "lot_id INT," +
      "sender_id INT," +
      "receiver_id INT," +
      'message_type ENUM("button_action", "system_alert") DEFAULT "button_action",' +
      "payload VARCHAR(255) NOT NULL," +
      "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
  );
  console.log("Database and tables ready with Image & Analytics support!");
}

// à¦²à¦¾à¦‡à¦­ à¦¬à¦¿à¦œà¦¨à§‡à¦¸ à¦®à§‡à¦Ÿà§à¦°à¦¿à¦•à§à¦¸ API
app.get("/api/stats", async (req, res) => {
  try {
    const [[lotStats]] = await pool.query(
      'SELECT COUNT(*) AS activeLots, COALESCE(SUM(total_quantity * price_per_unit), 0) AS totalStockValue FROM product_lots WHERE status = "available"',
    );
    const [[orderStats]] = await pool.query(
      "SELECT COUNT(*) AS totalOrders, COALESCE(SUM(total_amount), 0) AS escrowVolume, COALESCE(SUM(platform_fee), 0) AS totalCommission FROM orders",
    );
    res.json({
      activeLots: lotStats.activeLots,
      totalStockValue: Number(lotStats.totalStockValue),
      totalOrders: orderStats.totalOrders,
      escrowVolume: Number(orderStats.escrowVolume),
      totalCommission: Number(orderStats.totalCommission),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// à¦¡à¦¾à¦Ÿà¦¾à¦¬à§‡à¦œ à¦¬à§à¦¯à¦¾à¦•à¦†à¦ª à¦¡à¦¾à¦‰à¦¨à¦²à§‹à¦¡ API
app.get("/api/admin/backup", async (req, res) => {
  try {
    const [users] = await pool.query(
      "SELECT user_id, name, email, role, created_at FROM users",
    );
    const [suppliers] = await pool.query("SELECT * FROM suppliers");
    const [lots] = await pool.query("SELECT * FROM product_lots");
    const [orders] = await pool.query("SELECT * FROM orders");
    const backupData = {
      exportedAt: new Date().toISOString(),
      users,
      suppliers,
      lots,
      orders,
    };
    res.setHeader(
      "Content-disposition",
      'attachment; filename="Katisha_DB_Backup_' + Date.now() + '.json"',
    );
    res.setHeader("Content-type", "application/json");
    res.send(JSON.stringify(backupData, null, 2));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/auth/register", async (req, res) => {
  const { name, email, password, role, company_name } = req.body;
  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    const [result] = await pool.query(
      "INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)",
      [name, email, hashedPassword, role],
    );
    if (role === "supplier") {
      const virtualCode = "SUP-" + Math.floor(1000 + Math.random() * 9000);
      await pool.query(
        "INSERT INTO suppliers (user_id, company_name, virtual_code) VALUES (?, ?, ?)",
        [result.insertId, company_name || name, virtualCode],
      );
    }
    res.status(201).json({ message: "Registration successful!" });
  } catch (err) {
    res.status(400).json({ error: "Email already exists or invalid data." });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const { email, password } = req.body;
  try {
    const [users] = await pool.query("SELECT * FROM users WHERE email = ?", [
      email,
    ]);
    if (!users.length)
      return res.status(400).json({ error: "User not found!" });

    const valid = await bcrypt.compare(password, users[0].password_hash);
    if (!valid) return res.status(400).json({ error: "Wrong password!" });

    const token = jwt.sign(
      { id: users[0].user_id, role: users[0].role },
      process.env.JWT_SECRET,
      { expiresIn: "24h" },
    );
    res.json({
      token,
      user: { id: users[0].user_id, name: users[0].name, role: users[0].role },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// à¦›à¦¬à¦¿à¦¸à¦¹ à¦¸à§à¦Ÿà¦• à¦²à¦Ÿ à¦†à¦ªà¦²à§‹à¦¡ API
app.post("/api/products", upload.single("productImage"), async (req, res) => {
  const {
    user_id,
    title,
    category,
    total_quantity,
    price_per_unit,
    stock_condition,
  } = req.body;
  const imageUrl = req.file ? "/uploads/" + req.file.filename : null;
  try {
    const [sup] = await pool.query(
      "SELECT supplier_id FROM suppliers WHERE user_id = ?",
      [user_id],
    );
    if (!sup.length)
      return res
        .status(403)
        .json({ error: "Only verified suppliers can upload stock." });

    const [result] = await pool.query(
      "INSERT INTO product_lots (supplier_id, title, category, total_quantity, price_per_unit, stock_condition, image_url) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [
        sup[0].supplier_id,
        title,
        category,
        total_quantity,
        price_per_unit,
        stock_condition,
        imageUrl,
      ],
    );
    res.status(201).json({
      message: "Stock lot with photo is now live!",
      lotId: result.insertId,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/products", async (req, res) => {
  try {
    const [lots] = await pool.query(
      "SELECT p.lot_id, p.title, p.category, p.total_quantity, p.price_per_unit, p.stock_condition, p.image_url, p.status, s.virtual_code " +
        "FROM product_lots p JOIN suppliers s ON p.supplier_id = s.supplier_id " +
        'WHERE p.status = "available" ORDER BY p.created_at DESC',
    );
    res.json(lots);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/orders", async (req, res) => {
  const { lot_id, buyer_id, quantity, price_per_unit } = req.body;
  const totalAmount = quantity * price_per_unit;
  const platformFee = +(totalAmount * 0.1).toFixed(2);
  const vatAmount = +(totalAmount * 0.05).toFixed(2);
  const supplierPayout = +(totalAmount - platformFee - vatAmount).toFixed(2);

  try {
    const [result] = await pool.query(
      'INSERT INTO orders (lot_id, buyer_id, quantity, total_amount, platform_fee, vat_amount, supplier_payout, status) VALUES (?, ?, ?, ?, ?, ?, ?, "escrow_active")',
      [
        lot_id,
        buyer_id,
        quantity,
        totalAmount,
        platformFee,
        vatAmount,
        supplierPayout,
      ],
    );
    res.status(201).json({
      message: "Order & Escrow payment confirmed!",
      orderId: result.insertId,
      invoice: { totalAmount, platformFee, vatAmount, supplierPayout },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/orders", async (req, res) => {
  try {
    const [orders] = await pool.query(
      "SELECT * FROM orders ORDER BY created_at DESC",
    );
    res.json(orders);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/orders/gps", async (req, res) => {
  const { orderId, lat, lng } = req.body;
  try {
    await pool.query(
      'UPDATE orders SET current_lat = ?, current_lng = ?, status = "shipped" WHERE order_id = ?',
      [lat, lng, orderId],
    );
    res.json({ message: "GPS Pin-Drop Locked & Shipped!" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/shipping/label/:orderId", async (req, res) => {
  const { orderId } = req.params;
  const doc = new PDFDocument({ margin: 40 });
  const filename = "Katisha_Blind_Label_" + orderId + ".pdf";

  res.setHeader(
    "Content-disposition",
    'attachment; filename="' + filename + '"',
  );
  res.setHeader("Content-type", "application/pdf");
  doc.pipe(res);

  doc
    .fontSize(20)
    .text("KATISHA GLOBAL B2B - BLIND SHIPPING LABEL", { align: "center" });
  doc.moveDown();
  doc.fontSize(12).text("Order Reference: #KAT-" + orderId);
  doc.text(
    "Origin Hub: Katisha Verified Fulfillment Center (Supplier Identity Masked)",
  );
  doc.text("Destination: Verified Buyer Warehouse (GPS Pin Locked)");
  doc.moveDown();
  doc
    .fontSize(10)
    .text(
      "SECURITY NOTICE: Direct contact or unmasked labeling is strictly prohibited.",
    );
  doc.end();
});

const allowedButtons = [
  "Request Sample Lot",
  "Accept Listed Price",
  "Request 5% Bulk Discount",
  "Confirm Escrow Order",
  "Ready for Blind Pickup",
];
const blockedPatterns = [
  /01[3-9]\d{8}/,
  /@/,
  /\.com|\.net|\.org|http|www/i,
  /whatsapp|imo|telegram|call/i,
];

io.on("connection", (socket) => {
  socket.on("join_lot", (lotId) => socket.join("lot_" + lotId));

  socket.on(
    "send_button_action",
    async ({ lot_id, sender_id, receiver_id, action }) => {
      if (
        !allowedButtons.includes(action) ||
        blockedPatterns.some((p) => p.test(action))
      ) {
        socket.emit("security_warning", {
          message: "Security Alert: Only predefined buttons are allowed!",
        });
        return;
      }
      await pool.query(
        'INSERT INTO messages (lot_id, sender_id, receiver_id, message_type, payload) VALUES (?, ?, ?, "button_action", ?)',
        [lot_id, sender_id, receiver_id, action],
      );
      io.to("lot_" + lot_id).emit("receive_action", {
        sender_id,
        action,
        time: new Date().toLocaleTimeString(),
      });
    },
  );
});

const PORT = process.env.PORT || 5000;
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const mysql = require("mysql2/promise");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const PDFDocument = require("pdfkit");
const rateLimit = require("express-rate-limit");
const cors = require("cors");
const multer = require("multer");
const path = require("path");
require("dotenv").config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

// à¦‡à¦®à§‡à¦œ à¦†à¦ªà¦²à§‹à¦¡ à¦•à¦¨à¦«à¦¿à¦—à¦¾à¦°à§‡à¦¶à¦¨ (Multer)
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, "public/uploads/");
  },
  filename: function (req, file, cb) {
    cb(null, "lot_" + Date.now() + path.extname(file.originalname));
  },
});
const upload = multer({ storage: storage });

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  message: { error: "Too many requests, please try again later." },
});
app.use("/api/", limiter);

let pool;

async function initDatabase() {
  const tempConn = await mysql.createConnection({ allowPublicKeyRetrieval: true, ssl: { rejectUnauthorized: false },
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    port: process.env.DB_PORT || 3306, password: process.env.DB_PASSWORD,
  });
  await tempConn.query(
    "CREATE DATABASE IF NOT EXISTS " + process.env.DB_NAME + "",
  );
  await tempConn.end();

  pool = mysql.createPool({ allowPublicKeyRetrieval: true, ssl: { rejectUnauthorized: false },
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    port: process.env.DB_PORT || 3306, password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME, allowPublicKeyRetrieval: true, ssl: { rejectUnauthorized: false },
    waitForConnections: true,
    connectionLimit: 10,
  });

  await pool.query(
    "CREATE TABLE IF NOT EXISTS users (" +
      "user_id INT AUTO_INCREMENT PRIMARY KEY," +
      "name VARCHAR(100) NOT NULL," +
      "email VARCHAR(100) UNIQUE NOT NULL," +
      "password_hash VARCHAR(255) NOT NULL," +
     "role VARCHAR(50) NOT NULL," +
      "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
  );

  await pool.query(
    "CREATE TABLE IF NOT EXISTS suppliers (" +
      "supplier_id INT AUTO_INCREMENT PRIMARY KEY," +
      "user_id INT UNIQUE," +
      "company_name VARCHAR(150) NOT NULL," +
      "virtual_code VARCHAR(50) NOT NULL," +
      "FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE)",
  );

  await pool.query(
    "CREATE TABLE IF NOT EXISTS product_lots (" +
      "lot_id INT AUTO_INCREMENT PRIMARY KEY," +
      "supplier_id INT," +
      "title VARCHAR(200) NOT NULL," +
      "category VARCHAR(100)," +
      "total_quantity INT NOT NULL," +
      "price_per_unit DECIMAL(10, 2) NOT NULL," +
      'stock_condition ENUM("excess", "deadstock", "surplus") NOT NULL,' +
      "image_url VARCHAR(255) DEFAULT NULL," +
      'status ENUM("available", "sold") DEFAULT "available",' +
      "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP," +
      "FOREIGN KEY (supplier_id) REFERENCES suppliers(supplier_id) ON DELETE CASCADE)",
  );

  // à¦ªà§à¦°à§‹à¦¨à§‹ à¦Ÿà§‡à¦¬à¦¿à¦²à§‡ image_url à¦•à¦²à¦¾à¦® à¦¨à¦¾ à¦¥à¦¾à¦•à¦²à§‡ à¦…à¦Ÿà§‹ à¦¯à§‹à¦— à¦•à¦°à¦¾
  try {
    await pool.query(
      "ALTER TABLE product_lots ADD COLUMN image_url VARCHAR(255) DEFAULT NULL",
    );
  } catch (e) {}

  await pool.query(
    "CREATE TABLE IF NOT EXISTS orders (" +
      "order_id INT AUTO_INCREMENT PRIMARY KEY," +
      "lot_id INT," +
      "buyer_id INT," +
      "quantity INT NOT NULL," +
      "total_amount DECIMAL(10, 2) NOT NULL," +
      "platform_fee DECIMAL(10, 2) DEFAULT 0," +
      "vat_amount DECIMAL(10, 2) DEFAULT 0," +
      "supplier_payout DECIMAL(10, 2) DEFAULT 0," +
      "current_lat VARCHAR(50)," +
      "current_lng VARCHAR(50)," +
      'status ENUM("pending", "escrow_active", "shipped", "completed") DEFAULT "pending",' +
      "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP," +
      "FOREIGN KEY (lot_id) REFERENCES product_lots(lot_id)," +
      "FOREIGN KEY (buyer_id) REFERENCES users(user_id))",
  );

  await pool.query(
    "CREATE TABLE IF NOT EXISTS messages (" +
      "message_id INT AUTO_INCREMENT PRIMARY KEY," +
      "lot_id INT," +
      "sender_id INT," +
      "receiver_id INT," +
      'message_type ENUM("button_action", "system_alert") DEFAULT "button_action",' +
      "payload VARCHAR(255) NOT NULL," +
      "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
  );
  console.log("Database and tables ready with Image & Analytics support!");
}

// à¦²à¦¾à¦‡à¦­ à¦¬à¦¿à¦œà¦¨à§‡à¦¸ à¦®à§‡à¦Ÿà§à¦°à¦¿à¦•à§à¦¸ API
app.get("/api/stats", async (req, res) => {
  try {
    const [[lotStats]] = await pool.query(
      'SELECT COUNT(*) AS activeLots, COALESCE(SUM(total_quantity * price_per_unit), 0) AS totalStockValue FROM product_lots WHERE status = "available"',
    );
    const [[orderStats]] = await pool.query(
      "SELECT COUNT(*) AS totalOrders, COALESCE(SUM(total_amount), 0) AS escrowVolume, COALESCE(SUM(platform_fee), 0) AS totalCommission FROM orders",
    );
    res.json({
      activeLots: lotStats.activeLots,
      totalStockValue: Number(lotStats.totalStockValue),
      totalOrders: orderStats.totalOrders,
      escrowVolume: Number(orderStats.escrowVolume),
      totalCommission: Number(orderStats.totalCommission),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// à¦¡à¦¾à¦Ÿà¦¾à¦¬à§‡à¦œ à¦¬à§à¦¯à¦¾à¦•à¦†à¦ª à¦¡à¦¾à¦‰à¦¨à¦²à§‹à¦¡ API
app.get("/api/admin/backup", async (req, res) => {
  try {
    const [users] = await pool.query(
      "SELECT user_id, name, email, role, created_at FROM users",
    );
    const [suppliers] = await pool.query("SELECT * FROM suppliers");
    const [lots] = await pool.query("SELECT * FROM product_lots");
    const [orders] = await pool.query("SELECT * FROM orders");
    const backupData = {
      exportedAt: new Date().toISOString(),
      users,
      suppliers,
      lots,
      orders,
    };
    res.setHeader(
      "Content-disposition",
      'attachment; filename="Katisha_DB_Backup_' + Date.now() + '.json"',
    );
    res.setHeader("Content-type", "application/json");
    res.send(JSON.stringify(backupData, null, 2));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/auth/register", async (req, res) => {
  const { name, email, password, role, company_name } = req.body;
  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    const [result] = await pool.query(
      "INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)",
      [name, email, hashedPassword, role],
    );
    if (role === "supplier") {
      const virtualCode = "SUP-" + Math.floor(1000 + Math.random() * 9000);
      await pool.query(
        "INSERT INTO suppliers (user_id, company_name, virtual_code) VALUES (?, ?, ?)",
        [result.insertId, company_name || name, virtualCode],
      );
    }
    res.status(201).json({ message: "Registration successful!" });
  } catch (err) {
    res.status(400).json({ error: "Email already exists or invalid data." });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const { email, password } = req.body;
  try {
    const [users] = await pool.query("SELECT * FROM users WHERE email = ?", [
      email,
    ]);
    if (!users.length)
      return res.status(400).json({ error: "User not found!" });

    const valid = await bcrypt.compare(password, users[0].password_hash);
    if (!valid) return res.status(400).json({ error: "Wrong password!" });

    const token = jwt.sign(
      { id: users[0].user_id, role: users[0].role },
      process.env.JWT_SECRET,
      { expiresIn: "24h" },
    );
    res.json({
      token,
      user: { id: users[0].user_id, name: users[0].name, role: users[0].role },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// à¦›à¦¬à¦¿à¦¸à¦¹ à¦¸à§à¦Ÿà¦• à¦²à¦Ÿ à¦†à¦ªà¦²à§‹à¦¡ API
app.post("/api/products", upload.single("productImage"), async (req, res) => {
  const {
    user_id,
    title,
    category,
    total_quantity,
    price_per_unit,
    stock_condition,
  } = req.body;
  const imageUrl = req.file ? "/uploads/" + req.file.filename : null;
  try {
    const [sup] = await pool.query(
      "SELECT supplier_id FROM suppliers WHERE user_id = ?",
      [user_id],
    );
    if (!sup.length)
      return res
        .status(403)
        .json({ error: "Only verified suppliers can upload stock." });

    const [result] = await pool.query(
      "INSERT INTO product_lots (supplier_id, title, category, total_quantity, price_per_unit, stock_condition, image_url) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [
        sup[0].supplier_id,
        title,
        category,
        total_quantity,
        price_per_unit,
        stock_condition,
        imageUrl,
      ],
    );
    res.status(201).json({
      message: "Stock lot with photo is now live!",
      lotId: result.insertId,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/products", async (req, res) => {
  try {
    const [lots] = await pool.query(
      "SELECT p.lot_id, p.title, p.category, p.total_quantity, p.price_per_unit, p.stock_condition, p.image_url, p.status, s.virtual_code " +
        "FROM product_lots p JOIN suppliers s ON p.supplier_id = s.supplier_id " +
        'WHERE p.status = "available" ORDER BY p.created_at DESC',
    );
    res.json(lots);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/orders", async (req, res) => {
  const { lot_id, buyer_id, quantity, price_per_unit } = req.body;
  const totalAmount = quantity * price_per_unit;
  const platformFee = +(totalAmount * 0.1).toFixed(2);
  const vatAmount = +(totalAmount * 0.05).toFixed(2);
  const supplierPayout = +(totalAmount - platformFee - vatAmount).toFixed(2);

  try {
    const [result] = await pool.query(
      'INSERT INTO orders (lot_id, buyer_id, quantity, total_amount, platform_fee, vat_amount, supplier_payout, status) VALUES (?, ?, ?, ?, ?, ?, ?, "escrow_active")',
      [
        lot_id,
        buyer_id,
        quantity,
        totalAmount,
        platformFee,
        vatAmount,
        supplierPayout,
      ],
    );
    res.status(201).json({
      message: "Order & Escrow payment confirmed!",
      orderId: result.insertId,
      invoice: { totalAmount, platformFee, vatAmount, supplierPayout },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/orders", async (req, res) => {
  try {
    const [orders] = await pool.query(
      "SELECT * FROM orders ORDER BY created_at DESC",
    );
    res.json(orders);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/orders/gps", async (req, res) => {
  const { orderId, lat, lng } = req.body;
  try {
    await pool.query(
      'UPDATE orders SET current_lat = ?, current_lng = ?, status = "shipped" WHERE order_id = ?',
      [lat, lng, orderId],
    );
    res.json({ message: "GPS Pin-Drop Locked & Shipped!" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/shipping/label/:orderId", async (req, res) => {
  const { orderId } = req.params;
  const doc = new PDFDocument({ margin: 40 });
  const filename = "Katisha_Blind_Label_" + orderId + ".pdf";

  res.setHeader(
    "Content-disposition",
    'attachment; filename="' + filename + '"',
  );
  res.setHeader("Content-type", "application/pdf");
  doc.pipe(res);

  doc
    .fontSize(20)
    .text("KATISHA GLOBAL B2B - BLIND SHIPPING LABEL", { align: "center" });
  doc.moveDown();
  doc.fontSize(12).text("Order Reference: #KAT-" + orderId);
  doc.text(
    "Origin Hub: Katisha Verified Fulfillment Center (Supplier Identity Masked)",
  );
  doc.text("Destination: Verified Buyer Warehouse (GPS Pin Locked)");
  doc.moveDown();
  doc
    .fontSize(10)
    .text(
      "SECURITY NOTICE: Direct contact or unmasked labeling is strictly prohibited.",
    );
  doc.end();
});

const allowedButtons = [
  "Request Sample Lot",
  "Accept Listed Price",
  "Request 5% Bulk Discount",
  "Confirm Escrow Order",
  "Ready for Blind Pickup",
];
const blockedPatterns = [
  /01[3-9]\d{8}/,
  /@/,
  /\.com|\.net|\.org|http|www/i,
  /whatsapp|imo|telegram|call/i,
];

io.on("connection", (socket) => {
  socket.on("join_lot", (lotId) => socket.join("lot_" + lotId));

  socket.on(
    "send_button_action",
    async ({ lot_id, sender_id, receiver_id, action }) => {
      if (
        !allowedButtons.includes(action) ||
        blockedPatterns.some((p) => p.test(action))
      ) {
        socket.emit("security_warning", {
          message: "Security Alert: Only predefined buttons are allowed!",
        });
        return;
      }
      await pool.query(
        'INSERT INTO messages (lot_id, sender_id, receiver_id, message_type, payload) VALUES (?, ?, ?, "button_action", ?)',
        [lot_id, sender_id, receiver_id, action],
      );
      io.to("lot_" + lot_id).emit("receive_action", {
        sender_id,
        action,
        time: new Date().toLocaleTimeString(),
      });
    },
  );
});

const PORT = process.env.PORT || 5000;
initDatabase()
  .then(() => {
    server.listen(PORT, () =>
      console.log("Katisha Server running at: http://localhost:" + PORT),
    );
  })
  .catch((err) => {
    console.error("Database connection error:", err.message);
  });
