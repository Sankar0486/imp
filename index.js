const express = require('express');
const admin = require('firebase-admin');
const cors = require('cors');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const fs = require('fs');
const { Pool } = require('pg');
require('dotenv').config();

const app = express();
const port = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

// Serve uploaded files statically
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Multer setup for handling video uploads to local disk
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = path.join(__dirname, 'uploads', 'videos');
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const videoId = uuidv4();
    const safeName = file.originalname.replace(/[^a-z0-9.]/gi, '_').replace(/_{2,}/g, '_');
    cb(null, `${videoId}-${safeName}`);
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: 1024 * 1024 * 1024 // 1GB max per video, adjust if needed
  }
});

// PostgreSQL pool
if (!process.env.DATABASE_URL) {
  console.error('❌ DATABASE_URL environment variable is not set. Please set it in your .env file.');
  console.error('Example: DATABASE_URL=postgresql://username:password@localhost:5432/database_name');
  process.exit(1);
}
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

// Handle pool errors
pool.on('error', (err) => {
  console.error('Unexpected error on idle client', err);
});

// Initialize Firebase Admin (still used for existing Firestore data)
let db;
try {
  const serviceAccount = require('./serviceAccountKey.json');
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
  db = admin.firestore();
  console.log('✅ Firebase Admin initialized successfully');

  // Auto-seed if database is empty
  initializeDatabase();
  // Ensure relational tables exist in PostgreSQL
  initializePostgres();
} catch (error) {
  console.error('❌ Firebase Admin initialization failed:', error.message);
}

async function initializeDatabase() {
  if (!db) return;
  const collections = ['treeData', 'programs', 'tasks', 'playStats'];

  for (const coll of collections) {
    const snapshot = await db.collection(coll).limit(1).get();
    if (snapshot.empty) {
      console.log(`🌱 Seeding collection: ${coll}...`);
      // Here we would normally import the data.
      // For now, seeding is done via /api/seed.
    }
  }
}

async function initializePostgres() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS videos (
        id UUID PRIMARY KEY,
        title TEXT,
        description TEXT,
        tags TEXT[],
        url TEXT NOT NULL,
        local_path TEXT NOT NULL,
        mime_type TEXT,
        size BIGINT,
        program_name TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS schedules (
        id UUID PRIMARY KEY,
        video_url TEXT NOT NULL,
        display_id TEXT,
        status TEXT,
        start_time TIMESTAMPTZ,
        end_time TIMESTAMPTZ,
        program_name TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS tree_nodes (
        id TEXT PRIMARY KEY,
        parent_id TEXT NULL REFERENCES tree_nodes(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('folder','device')),
        online INT NULL,
        total INT NULL,
        sort_order INT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS programs (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        bind_tasks INT NOT NULL DEFAULT 0,
        resolution TEXT NOT NULL,
        create_time DATE NOT NULL DEFAULT CURRENT_DATE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS tasks (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL,
        task_group TEXT NOT NULL,
        status TEXT NOT NULL,
        devices INT NOT NULL DEFAULT 0,
        create_time DATE NOT NULL DEFAULT CURRENT_DATE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS program_assignments (
        program_id UUID NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
        device_id TEXT NOT NULL REFERENCES tree_nodes(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (program_id, device_id)
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS task_assignments (
        task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        device_id TEXT NOT NULL REFERENCES tree_nodes(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (task_id, device_id)
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS play_stats (
        id UUID PRIMARY KEY,
        device_id TEXT NULL,
        filename TEXT NOT NULL,
        type TEXT NOT NULL,
        play_count INT NOT NULL DEFAULT 0,
        duration TEXT NOT NULL,
        played_at DATE NOT NULL DEFAULT CURRENT_DATE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS device_properties (
        device_id TEXT PRIMARY KEY REFERENCES tree_nodes(id) ON DELETE CASCADE,
        memory TEXT NULL,
        mac TEXT NULL,
        state TEXT NULL,
        location TEXT NULL,
        ip TEXT NULL,
        apk_version TEXT NULL,
        note TEXT NULL,
        resolution TEXT NULL,
        sys_version TEXT NULL,
        validity TEXT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS flow_stats (
        id UUID PRIMARY KEY,
        device_id TEXT NOT NULL,
        month TEXT NOT NULL, -- YYYY-MM
        average_flow INT NOT NULL DEFAULT 0,
        weekly_values INT[] NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (device_id, month)
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS device_settings (
        device_id TEXT PRIMARY KEY REFERENCES tree_nodes(id) ON DELETE CASCADE,
        volume INT NOT NULL DEFAULT 50,
        password TEXT NULL,
        daemon_time INT NOT NULL DEFAULT 60,
        video_type TEXT NOT NULL DEFAULT 'fullscreen',
        image_type TEXT NOT NULL DEFAULT 'fullscreen',
        pdf_show TEXT NOT NULL DEFAULT 'fullscreen',
        dual_screen TEXT NOT NULL DEFAULT 'full',
        play_stats BOOLEAN NOT NULL DEFAULT true,
        traffic_stats BOOLEAN NOT NULL DEFAULT true,
        logo_position TEXT NOT NULL DEFAULT 'top-left',
        wallpaper_horizontal_url TEXT NULL,
        wallpaper_vertical_url TEXT NULL,
        logo_url TEXT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    // In case the table already exists from an older version, ensure new columns exist
    await pool.query(`ALTER TABLE device_settings ADD COLUMN IF NOT EXISTS wallpaper_horizontal_url TEXT NULL;`);
    await pool.query(`ALTER TABLE device_settings ADD COLUMN IF NOT EXISTS wallpaper_vertical_url TEXT NULL;`);
    await pool.query(`ALTER TABLE device_settings ADD COLUMN IF NOT EXISTS logo_url TEXT NULL;`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS remote_commands (
        id UUID PRIMARY KEY,
        device_id TEXT NOT NULL REFERENCES tree_nodes(id) ON DELETE CASCADE,
        command TEXT NOT NULL,
        payload JSONB NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        result TEXT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        executed_at TIMESTAMPTZ NULL
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS device_monitoring (
        device_id TEXT PRIMARY KEY REFERENCES tree_nodes(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'offline',
        preview_url TEXT NULL,
        last_seen_at TIMESTAMPTZ NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS customers (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL,
        account TEXT NOT NULL,
        phone TEXT,
        email TEXT,
        online INT DEFAULT 0,
        offline INT DEFAULT 0,
        lower_online INT DEFAULT 0,
        lower_offline INT DEFAULT 0,
        state TEXT DEFAULT 'Enabled',
        authorized_devices TEXT,
        space_capacity TEXT,
        address TEXT,
        account_period DATE,
        video_percent NUMERIC(5,2) DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS system_logs (
        id UUID PRIMARY KEY,
        module TEXT NOT NULL,
        action TEXT NOT NULL,
        op_type TEXT NOT NULL,
        ip TEXT,
        username TEXT,
        occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    // Ensure a root node exists for sidebar tree
    const rootCheck = await pool.query(`SELECT id FROM tree_nodes WHERE id = 'root' LIMIT 1`);
    if (rootCheck.rows.length === 0) {
      await pool.query(
        `INSERT INTO tree_nodes (id, parent_id, name, type, online, total, sort_order)
         VALUES ('root', NULL, 'Client Manage', 'folder', 0, 0, 0)`
      );
    }

    // Ensure optional per-device schedule column exists
    await pool.query(`ALTER TABLE schedules ADD COLUMN IF NOT EXISTS device_id TEXT NULL`);

    console.log('✅ PostgreSQL tables initialized');
  } catch (err) {
    console.error('❌ Failed to initialize PostgreSQL tables:', err.message);
  }
}

const getAll = async (collectionName) => {
  const snapshot = await db.collection(collectionName).get();
  return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
};

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ---------- PostgreSQL-backed core APIs (no mock data) ----------

function buildTree(nodes) {
  const byId = new Map(nodes.map((n) => [n.id, { ...n, children: [] }]));
  const roots = [];
  for (const n of nodes) {
    const cur = byId.get(n.id);
    if (n.parentId) {
      const parent = byId.get(n.parentId);
      if (parent) parent.children.push(cur);
      else roots.push(cur);
    } else {
      roots.push(cur);
    }
  }
  const sortRec = (arr) => {
    arr.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    for (const c of arr) sortRec(c.children || []);
  };
  sortRec(roots);
  return roots;
}

// Tree (folders/devices)
app.get('/api/tree-data', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT tn.id, tn.parent_id AS "parentId", tn.name, tn.type, 
       COALESCE(dm.status = 'online', true) AS online, 
       tn.total, tn.sort_order AS "sortOrder"
       FROM tree_nodes tn
       LEFT JOIN device_monitoring dm ON tn.id = dm.device_id AND tn.type = 'device'
       ORDER BY tn.sort_order ASC, tn.name ASC`
    );
    res.json(buildTree(result.rows));
  } catch (e) {
    console.error('Get tree-data error:', e);
    res.status(500).json({ error: 'Failed to fetch tree data' });
  }
});

// Device properties (per device, editable fields)
app.get('/api/device-properties/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const result = await pool.query(
      `SELECT 
         device_id AS "deviceId",
         memory,
         mac,
         state,
         location,
         ip,
         apk_version AS "apkVersion",
         note,
         resolution,
         sys_version AS "sysVersion",
         validity
       FROM device_properties
       WHERE device_id = $1`,
      [deviceId]
    );
    if (result.rows.length === 0) {
      return res.json(null);
    }
    res.json(result.rows[0]);
  } catch (e) {
    console.error('Get device-properties error:', e);
    res.status(500).json({ error: 'Failed to fetch device properties' });
  }
});

app.patch('/api/device-properties/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const {
      memory,
      mac,
      state,
      location,
      ip,
      apkVersion,
      note,
      resolution,
      sysVersion,
      validity
    } = req.body;

    await pool.query(
      `
      INSERT INTO device_properties (
        device_id, memory, mac, state, location, ip, apk_version, note, resolution, sys_version, validity
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT (device_id) DO UPDATE SET
        memory = EXCLUDED.memory,
        mac = EXCLUDED.mac,
        state = EXCLUDED.state,
        location = EXCLUDED.location,
        ip = EXCLUDED.ip,
        apk_version = EXCLUDED.apk_version,
        note = EXCLUDED.note,
        resolution = EXCLUDED.resolution,
        sys_version = EXCLUDED.sys_version,
        validity = EXCLUDED.validity,
        updated_at = NOW()
      `,
      [
        deviceId,
        memory ?? null,
        mac ?? null,
        state ?? null,
        location ?? null,
        ip ?? null,
        apkVersion ?? null,
        note ?? null,
        resolution ?? null,
        sysVersion ?? null,
        validity ?? null
      ]
    );

    res.json({ success: true });
  } catch (e) {
    console.error('Update device-properties error:', e);
    res.status(500).json({ error: 'Failed to update device properties' });
  }
});

// Device settings (per device, Settings tab)
app.get('/api/device-settings/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const result = await pool.query(
      `SELECT 
         device_id AS "deviceId",
         volume,
         password,
         daemon_time AS "daemonTime",
         video_type AS "videoType",
         image_type AS "imageType",
         pdf_show AS "pdfShow",
         dual_screen AS "dualScreen",
         play_stats AS "playStats",
         traffic_stats AS "trafficStats",
         logo_position AS "logoPosition",
         wallpaper_horizontal_url AS "wallpaperHorizontalUrl",
         wallpaper_vertical_url AS "wallpaperVerticalUrl",
         logo_url AS "logoUrl"
       FROM device_settings
       WHERE device_id = $1`,
      [deviceId]
    );
    if (result.rows.length === 0) {
      return res.json(null);
    }
    res.json(result.rows[0]);
  } catch (e) {
    console.error('Get device-settings error:', e);
    res.status(500).json({ error: 'Failed to fetch device settings' });
  }
});

app.patch('/api/device-settings/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const {
      volume,
      password,
      daemonTime,
      videoType,
      imageType,
      pdfShow,
      dualScreen,
      playStats,
      trafficStats,
      logoPosition,
      wallpaperHorizontalUrl,
      wallpaperVerticalUrl,
      logoUrl
    } = req.body;

    await pool.query(
      `
      INSERT INTO device_settings (
        device_id, volume, password, daemon_time, video_type, image_type, pdf_show, dual_screen, play_stats, traffic_stats, logo_position, wallpaper_horizontal_url, wallpaper_vertical_url, logo_url
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      ON CONFLICT (device_id) DO UPDATE SET
        volume = EXCLUDED.volume,
        password = EXCLUDED.password,
        daemon_time = EXCLUDED.daemon_time,
        video_type = EXCLUDED.video_type,
        image_type = EXCLUDED.image_type,
        pdf_show = EXCLUDED.pdf_show,
        dual_screen = EXCLUDED.dual_screen,
        play_stats = EXCLUDED.play_stats,
        traffic_stats = EXCLUDED.traffic_stats,
        logo_position = EXCLUDED.logo_position,
        wallpaper_horizontal_url = EXCLUDED.wallpaper_horizontal_url,
        wallpaper_vertical_url = EXCLUDED.wallpaper_vertical_url,
        logo_url = EXCLUDED.logo_url,
        updated_at = NOW()
      `,
      [
        deviceId,
        volume ?? 50,
        password ?? null,
        daemonTime ?? 60,
        videoType ?? 'fullscreen',
        imageType ?? 'fullscreen',
        pdfShow ?? 'fullscreen',
        dualScreen ?? 'full',
        typeof playStats === 'boolean' ? playStats : true,
        typeof trafficStats === 'boolean' ? trafficStats : true,
        logoPosition ?? 'top-left',
        wallpaperHorizontalUrl ?? null,
        wallpaperVerticalUrl ?? null,
        logoUrl ?? null
      ]
    );

    res.json({ success: true });
  } catch (e) {
    console.error('Update device-settings error:', e);
    res.status(500).json({ error: 'Failed to update device settings' });
  }
});

// Multer storage for images (wallpapers, logos)
const imageStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = path.join(__dirname, 'uploads', 'images');
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const id = uuidv4();
    const safeName = file.originalname.replace(/\s+/g, '_');
    cb(null, `${id}-${safeName}`);
  }
});

const imageUpload = multer({
  storage: imageStorage,
  limits: {
    fileSize: 20 * 1024 * 1024 // 20MB per image
  }
});

// Device media upload (wallpapers & logo)
app.post('/api/device-media/:deviceId/wallpaper-horizontal', imageUpload.single('image'), async (req, res) => {
  try {
    const { deviceId } = req.params;
    if (!req.file) return res.status(400).json({ error: 'No image provided' });
    const relativeUrl = `/uploads/images/${req.file.filename}`;
    const fullUrl = `http://localhost:${port}${relativeUrl}`;

    await pool.query(
      `INSERT INTO device_settings (device_id, wallpaper_horizontal_url)
       VALUES ($1,$2)
       ON CONFLICT (device_id) DO UPDATE SET
         wallpaper_horizontal_url = EXCLUDED.wallpaper_horizontal_url,
         updated_at = NOW()`,
      [deviceId, fullUrl]
    );

    res.status(201).json({ url: fullUrl });
  } catch (e) {
    console.error('Upload wallpaper-horizontal error:', e);
    res.status(500).json({ error: 'Failed to upload wallpaper' });
  }
});

app.post('/api/device-media/:deviceId/wallpaper-vertical', imageUpload.single('image'), async (req, res) => {
  try {
    const { deviceId } = req.params;
    if (!req.file) return res.status(400).json({ error: 'No image provided' });
    const relativeUrl = `/uploads/images/${req.file.filename}`;
    const fullUrl = `http://localhost:${port}${relativeUrl}`;

    await pool.query(
      `INSERT INTO device_settings (device_id, wallpaper_vertical_url)
       VALUES ($1,$2)
       ON CONFLICT (device_id) DO UPDATE SET
         wallpaper_vertical_url = EXCLUDED.wallpaper_vertical_url,
         updated_at = NOW()`,
      [deviceId, fullUrl]
    );

    res.status(201).json({ url: fullUrl });
  } catch (e) {
    console.error('Upload wallpaper-vertical error:', e);
    res.status(500).json({ error: 'Failed to upload wallpaper' });
  }
});

app.post('/api/device-media/:deviceId/logo', imageUpload.single('image'), async (req, res) => {
  try {
    const { deviceId } = req.params;
    if (!req.file) return res.status(400).json({ error: 'No image provided' });
    const relativeUrl = `/uploads/images/${req.file.filename}`;
    const fullUrl = `http://localhost:${port}${relativeUrl}`;

    await pool.query(
      `INSERT INTO device_settings (device_id, logo_url)
       VALUES ($1,$2)
       ON CONFLICT (device_id) DO UPDATE SET
         logo_url = EXCLUDED.logo_url,
         updated_at = NOW()`,
      [deviceId, fullUrl]
    );

    res.status(201).json({ url: fullUrl });
  } catch (e) {
    console.error('Upload logo error:', e);
    res.status(500).json({ error: 'Failed to upload logo' });
  }
});

// Remote commands (Remote Command tab)
app.post('/api/remote-commands', async (req, res) => {
  try {
    const { deviceId, command, payload } = req.body;
    if (!deviceId || !command) {
      return res.status(400).json({ error: 'deviceId and command are required' });
    }
    const id = uuidv4();
    await pool.query(
      `INSERT INTO remote_commands (id, device_id, command, payload)
       VALUES ($1,$2,$3,$4)`,
      [id, deviceId, command, payload || null]
    );
    res.status(201).json({ id });
  } catch (e) {
    console.error('Create remote-command error:', e);
    res.status(500).json({ error: 'Failed to create remote command' });
  }
});

app.get('/api/remote-commands', async (req, res) => {
  try {
    const { deviceId } = req.query;
    const params = [];
    let where = '';
    if (deviceId) {
      params.push(deviceId);
      where = 'WHERE device_id = $1';
    }
    const result = await pool.query(
      `
      SELECT 
        id::text AS id,
        device_id AS "deviceId",
        command,
        payload,
        status,
        result,
        created_at AS "createdAt",
        executed_at AS "executedAt"
      FROM remote_commands
      ${where}
      ORDER BY created_at DESC
      LIMIT 50
      `,
      params
    );
    res.json(result.rows);
  } catch (e) {
    console.error('List remote-commands error:', e);
    res.status(500).json({ error: 'Failed to list remote commands' });
  }
});

// Add this route to handle command status updates
app.patch('/api/remote-commands/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { status, result } = req.body;
    
    await pool.query(
      `UPDATE remote_commands 
       SET status = $2, 
           result = $3, 
           executed_at = NOW() 
       WHERE id = $1`,
      [id, status, result]
    );
    
    res.json({ success: true });
  } catch (e) {
    console.error('Update remote-command error:', e);
    res.status(500).json({ error: 'Failed to update remote command' });
  }
});

// Remote monitoring (Remote Monitoring tab)
app.get('/api/remote-monitoring/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const result = await pool.query(
      `SELECT 
         device_id AS "deviceId",
         status,
         preview_url AS "previewUrl",
         last_seen_at AS "lastSeenAt"
       FROM device_monitoring
       WHERE device_id = $1`,
      [deviceId]
    );
    if (result.rows.length === 0) {
      return res.json(null);
    }
    res.json(result.rows[0]);
  } catch (e) {
    console.error('Get remote-monitoring error:', e);
    res.status(500).json({ error: 'Failed to fetch monitoring data' });
  }
});

app.patch('/api/remote-monitoring/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const { status, previewUrl, lastSeenAt } = req.body;
    await pool.query(
      `
      INSERT INTO device_monitoring (device_id, status, preview_url, last_seen_at)
      VALUES ($1,$2,$3,$4)
      ON CONFLICT (device_id) DO UPDATE SET
        status = EXCLUDED.status,
        preview_url = EXCLUDED.preview_url,
        last_seen_at = EXCLUDED.last_seen_at,
        updated_at = NOW()
      `,
      [
        deviceId,
        status || 'offline',
        previewUrl || null,
        lastSeenAt ? new Date(lastSeenAt) : null
      ]
    );
    res.json({ success: true });
  } catch (e) {
    console.error('Update remote-monitoring error:', e);
    res.status(500).json({ error: 'Failed to update monitoring data' });
  }
});

// Device properties (per device, editable fields)
app.get('/api/device-properties/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const result = await pool.query(
      `SELECT 
         device_id AS "deviceId",
         memory,
         mac,
         state,
         location,
         ip,
         apk_version AS "apkVersion",
         note,
         resolution,
         sys_version AS "sysVersion",
         validity
       FROM device_properties
       WHERE device_id = $1`,
      [deviceId]
    );
    if (result.rows.length === 0) {
      return res.json(null);
    }
    res.json(result.rows[0]);
  } catch (e) {
    console.error('Get device-properties error:', e);
    res.status(500).json({ error: 'Failed to fetch device properties' });
  }
});

app.patch('/api/device-properties/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const {
      memory,
      mac,
      state,
      location,
      ip,
      apkVersion,
      note,
      resolution,
      sysVersion,
      validity
    } = req.body;

    await pool.query(
      `
      INSERT INTO device_properties (
        device_id, memory, mac, state, location, ip, apk_version, note, resolution, sys_version, validity
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT (device_id) DO UPDATE SET
        memory = EXCLUDED.memory,
        mac = EXCLUDED.mac,
        state = EXCLUDED.state,
        location = EXCLUDED.location,
        ip = EXCLUDED.ip,
        apk_version = EXCLUDED.apk_version,
        note = EXCLUDED.note,
        resolution = EXCLUDED.resolution,
        sys_version = EXCLUDED.sys_version,
        validity = EXCLUDED.validity,
        updated_at = NOW()
      `,
      [
        deviceId,
        memory ?? null,
        mac ?? null,
        state ?? null,
        location ?? null,
        ip ?? null,
        apkVersion ?? null,
        note ?? null,
        resolution ?? null,
        sysVersion ?? null,
        validity ?? null
      ]
    );

    res.json({ success: true });
  } catch (e) {
    console.error('Update device-properties error:', e);
    res.status(500).json({ error: 'Failed to update device properties' });
  }
});

app.post('/api/tree-nodes', async (req, res) => {
  try {
    const { id, parentId, name, type, online, total, sortOrder } = req.body;
    if (!id || !name || !type) return res.status(400).json({ error: 'id, name, type are required' });
    await pool.query(
      `INSERT INTO tree_nodes (id, parent_id, name, type, online, total, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, parentId || null, name, type, online ?? null, total ?? null, sortOrder ?? 0]
    );
    res.status(201).json({ id });
  } catch (e) {
    console.error('Create tree-node error:', e);
    res.status(500).json({ error: 'Failed to create tree node' });
  }
});

app.patch('/api/tree-nodes/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { name, parentId, online, total, sortOrder } = req.body;
    await pool.query(
      `UPDATE tree_nodes
       SET name = COALESCE($2, name),
           parent_id = COALESCE($3, parent_id),
           online = COALESCE($4, online),
           total = COALESCE($5, total),
           sort_order = COALESCE($6, sort_order),
           updated_at = NOW()
       WHERE id = $1`,
      [id, name ?? null, parentId ?? null, online ?? null, total ?? null, sortOrder ?? null]
    );
    res.json({ success: true });
  } catch (e) {
    console.error('Update tree-node error:', e);
    res.status(500).json({ error: 'Failed to update tree node' });
  }
});

app.delete('/api/tree-nodes/:id', async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query('DELETE FROM tree_nodes WHERE id = $1', [id]);
    res.json({ success: true });
  } catch (e) {
    console.error('Delete tree-node error:', e);
    res.status(500).json({ error: 'Failed to delete tree node' });
  }
});

// Programs
app.get('/api/programs', async (req, res) => {
  try {
    const { deviceId } = req.query;
    let result;
    if (deviceId) {
      result = await pool.query(
        `SELECT p.id::text AS id, p.name, p.type, p.bind_tasks AS "bindTasks", p.resolution, to_char(p.create_time, 'YYYY-MM-DD') AS "createTime",
         COALESCE((SELECT array_agg(pa.device_id) FROM program_assignments pa WHERE pa.program_id = p.id), '{}') AS "assignedDeviceIds"
         FROM programs p
         INNER JOIN program_assignments pa ON pa.program_id = p.id AND pa.device_id = $1
         ORDER BY p.created_at DESC`,
        [deviceId]
      );
    } else {
      result = await pool.query(
        `SELECT p.id::text AS id, p.name, p.type, p.bind_tasks AS "bindTasks", p.resolution, to_char(p.create_time, 'YYYY-MM-DD') AS "createTime",
         COALESCE((SELECT array_agg(pa.device_id) FROM program_assignments pa WHERE pa.program_id = p.id), '{}') AS "assignedDeviceIds"
         FROM programs p
         ORDER BY p.created_at DESC`
      );
    }
    const rows = result.rows.map(r => ({
      ...r,
      assignedDeviceIds: Array.isArray(r.assignedDeviceIds) ? r.assignedDeviceIds : (r.assignedDeviceIds || [])
    }));
    res.json(rows);
  } catch (e) {
    console.error('Get programs error:', e);
    res.status(500).json({ error: 'Failed to fetch programs' });
  }
});

app.post('/api/programs', async (req, res) => {
  try {
    const { name, type, bindTasks, resolution, createTime, deviceId } = req.body;
    if (!name || !type || !resolution) return res.status(400).json({ error: 'name, type, resolution are required' });
    const id = uuidv4();
    await pool.query(
      `INSERT INTO programs (id, name, type, bind_tasks, resolution, create_time)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [id, name, type, bindTasks ?? 0, resolution, createTime ? new Date(createTime) : new Date()]
    );
    if (deviceId) {
      await pool.query(
        `INSERT INTO program_assignments (program_id, device_id) VALUES ($1,$2) ON CONFLICT (program_id, device_id) DO NOTHING`,
        [id, deviceId]
      );
    }
    res.status(201).json({ id, name, type, bindTasks: bindTasks ?? 0, resolution, createTime: createTime || new Date().toISOString().split('T')[0], assignedDeviceId: deviceId || null });
  } catch (e) {
    console.error('Create program error:', e);
    res.status(500).json({ error: 'Failed to create program' });
  }
});

app.post('/api/programs/:id/assign', async (req, res) => {
  try {
    const { id } = req.params;
    const { deviceId } = req.body;
    if (!deviceId) return res.status(400).json({ error: 'deviceId is required' });
    await pool.query(
      `INSERT INTO program_assignments (program_id, device_id) VALUES ($1,$2) ON CONFLICT (program_id, device_id) DO NOTHING`,
      [id, deviceId]
    );
    res.json({ success: true });
  } catch (e) {
    console.error('Assign program error:', e);
    res.status(500).json({ error: 'Failed to assign program to device' });
  }
});

// Remove device assignment from program and its schedules for that device
app.delete('/api/programs/:id/assign/:deviceId', async (req, res) => {
  try {
    const { id, deviceId } = req.params;

    // Look up program name (used in schedules table)
    const progRes = await pool.query('SELECT name FROM programs WHERE id = $1', [id]);
    const programRow = progRes.rows[0];
    const programName = programRow ? programRow.name : null;

    // Remove assignment
    await pool.query(
      'DELETE FROM program_assignments WHERE program_id = $1 AND device_id = $2',
      [id, deviceId]
    );

    // Remove schedules for this program on this device, if we know the name
    if (programName) {
      await pool.query(
        'DELETE FROM schedules WHERE device_id = $1 AND program_name = $2',
        [deviceId, programName]
      );
    }

    res.json({ success: true });
  } catch (e) {
    console.error('Unassign program error:', e);
    res.status(500).json({ error: 'Failed to remove program assignment and schedules' });
  }
});

app.delete('/api/programs/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM programs WHERE id = $1', [req.params.id]);
    res.json({ success: true });
  } catch (e) {
    console.error('Delete program error:', e);
    res.status(500).json({ error: 'Failed to delete program' });
  }
});

// Tasks
app.get('/api/tasks', async (req, res) => {
  try {
    const { deviceId } = req.query;
    let result;
    if (deviceId) {
      result = await pool.query(
        `SELECT t.id::text AS id, t.name, t.task_group AS "group", t.status, t.devices, to_char(t.create_time, 'YYYY-MM-DD') AS "createTime",
         COALESCE((SELECT array_agg(ta.device_id) FROM task_assignments ta WHERE ta.task_id = t.id), '{}') AS "assignedDeviceIds"
         FROM tasks t
         INNER JOIN task_assignments ta ON ta.task_id = t.id AND ta.device_id = $1
         ORDER BY t.created_at DESC`,
        [deviceId]
      );
    } else {
      result = await pool.query(
        `SELECT t.id::text AS id, t.name, t.task_group AS "group", t.status, t.devices, to_char(t.create_time, 'YYYY-MM-DD') AS "createTime",
         COALESCE((SELECT array_agg(ta.device_id) FROM task_assignments ta WHERE ta.task_id = t.id), '{}') AS "assignedDeviceIds"
         FROM tasks t
         ORDER BY t.created_at DESC`
      );
    }
    const rows = result.rows.map(r => ({
      ...r,
      assignedDeviceIds: Array.isArray(r.assignedDeviceIds) ? r.assignedDeviceIds : (r.assignedDeviceIds || [])
    }));
    res.json(rows);
  } catch (e) {
    console.error('Get tasks error:', e);
    res.status(500).json({ error: 'Failed to fetch tasks' });
  }
});

app.post('/api/tasks', async (req, res) => {
  try {
    const { name, group, status, devices, createTime, deviceId } = req.body;
    if (!name || !group) return res.status(400).json({ error: 'name and group are required' });
    const id = uuidv4();
    const deviceCount = deviceId ? 1 : (devices ?? 0);
    await pool.query(
      `INSERT INTO tasks (id, name, task_group, status, devices, create_time)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [id, name, group, status || 'Running', deviceCount, createTime ? new Date(createTime) : new Date()]
    );
    if (deviceId) {
      await pool.query(
        `INSERT INTO task_assignments (task_id, device_id) VALUES ($1,$2) ON CONFLICT (task_id, device_id) DO NOTHING`,
        [id, deviceId]
      );
      await pool.query(`UPDATE tasks SET devices = (SELECT COUNT(*) FROM task_assignments WHERE task_id = $1) WHERE id = $1`, [id]);
    }
    res.status(201).json({ id, name, group, status: status || 'Running', devices: deviceCount, createTime: createTime || new Date().toISOString().split('T')[0], assignedDeviceId: deviceId || null });
  } catch (e) {
    console.error('Create task error:', e);
    res.status(500).json({ error: 'Failed to create task' });
  }
});

app.post('/api/tasks/:id/assign', async (req, res) => {
  try {
    const { id } = req.params;
    const { deviceId } = req.body;
    if (!deviceId) return res.status(400).json({ error: 'deviceId is required' });
    await pool.query(
      `INSERT INTO task_assignments (task_id, device_id) VALUES ($1,$2) ON CONFLICT (task_id, device_id) DO NOTHING`,
      [id, deviceId]
    );
    await pool.query(`UPDATE tasks SET devices = (SELECT COUNT(*) FROM task_assignments WHERE task_id = $1) WHERE id = $1`, [id]);
    res.json({ success: true });
  } catch (e) {
    console.error('Assign task error:', e);
    res.status(500).json({ error: 'Failed to assign task to device' });
  }
});

app.delete('/api/tasks/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM tasks WHERE id = $1', [req.params.id]);
    res.json({ success: true });
  } catch (e) {
    console.error('Delete task error:', e);
    res.status(500).json({ error: 'Failed to delete task' });
  }
});

// Play stats
app.get('/api/play-stats', async (req, res) => {
  try {
    const { deviceId, startDate, endDate } = req.query;
    const where = [];
    const params = [];
    if (deviceId) { params.push(deviceId); where.push(`device_id = $${params.length}`); }
    if (startDate) { params.push(startDate); where.push(`played_at >= $${params.length}`); }
    if (endDate) { params.push(endDate); where.push(`played_at <= $${params.length}`); }
    const sql = `
      SELECT id::text AS id, filename, type, play_count AS "playCount", duration, to_char(played_at, 'YYYY-MM-DD') AS date
      FROM play_stats
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY played_at DESC, created_at DESC
    `;
    const result = await pool.query(sql, params);
    res.json(result.rows);
  } catch (e) {
    console.error('Get play-stats error:', e);
    res.status(500).json({ error: 'Failed to fetch play stats' });
  }
});

app.post('/api/play-stats', async (req, res) => {
  try {
    const {
      deviceId,
      filename,
      type,
      playCount,
      duration,
      playedAt
    } = req.body;

    if (!filename || !type || !duration) {
      return res.status(400).json({ error: 'filename, type and duration are required' });
    }

    const id = uuidv4();
    await pool.query(
      `INSERT INTO play_stats (
         id, device_id, filename, type, play_count, duration, played_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        id,
        deviceId || null,
        filename,
        type,
        playCount ?? 1,
        duration,
        playedAt ? new Date(playedAt) : new Date()
      ]
    );

    res.status(201).json({ id });
  } catch (e) {
    console.error('Create play-stats error:', e);
    res.status(500).json({ error: 'Failed to create play stat' });
  }
});

app.delete('/api/play-stats/:id', async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query('DELETE FROM play_stats WHERE id = $1', [id]);
    res.json({ success: true });
  } catch (e) {
    console.error('Delete play-stats error:', e);
    res.status(500).json({ error: 'Failed to delete play stat' });
  }
});

// Flow stats
app.get('/api/flow-stats', async (req, res) => {
  try {
    const { deviceId, month } = req.query;
    if (!deviceId || !month) return res.status(400).json({ error: 'deviceId and month are required' });
    const result = await pool.query(
      `SELECT average_flow AS "averageFlow", weekly_values AS "weeklyValues"
       FROM flow_stats
       WHERE device_id = $1 AND month = $2`,
      [deviceId, month]
    );
    if (result.rows.length === 0) return res.json(null);

    const weeklyValues = result.rows[0].weeklyValues || [];
    const monthlyData = (weeklyValues.length ? weeklyValues : [0, 0, 0, 0]).map((v, idx) => ({
      label: `Week ${idx + 1}`,
      value: v
    }));
    res.json({ averageFlow: result.rows[0].averageFlow, monthlyData });
  } catch (e) {
    console.error('Get flow-stats error:', e);
    res.status(500).json({ error: 'Failed to fetch flow stats' });
  }
});

// Device self-registration from TV client
app.post('/api/device-register', async (req, res) => {
  const {
    deviceId,
    name,
    mac,
    ip,
    memory,
    resolution,
    sysVersion,
    apkVersion,
    location,
    note,
    state
  } = req.body;

  if (!deviceId) {
    return res.status(400).json({ error: 'deviceId is required' });
  }

  const displayName = name || deviceId;

  try {
    await pool.query('BEGIN');

    await pool.query(
      `INSERT INTO tree_nodes (id, parent_id, name, type, online, total, sort_order)
       VALUES ($1,'root',$2,'device',0,0,0)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         updated_at = NOW()`,
      [deviceId, displayName]
    );

    await pool.query(
      `
      INSERT INTO device_properties (
        device_id, memory, mac, state, location, ip, apk_version, note, resolution, sys_version, validity
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL)
      ON CONFLICT (device_id) DO UPDATE SET
        memory = EXCLUDED.memory,
        mac = EXCLUDED.mac,
        state = EXCLUDED.state,
        location = EXCLUDED.location,
        ip = EXCLUDED.ip,
        apk_version = EXCLUDED.apk_version,
        note = EXCLUDED.note,
        resolution = EXCLUDED.resolution,
        sys_version = EXCLUDED.sys_version,
        updated_at = NOW()
      `,
      [
        deviceId,
        memory || null,
        mac || null,
        state || null,
        location || null,
        ip || null,
        apkVersion || null,
        note || null,
        resolution || null,
        sysVersion || null
      ]
    );

    await pool.query('COMMIT');

    res.json({ success: true });
  } catch (e) {
    await pool.query('ROLLBACK');
    console.error('Device register error:', e);
    res.status(500).json({ error: 'Failed to register device' });
  }
});

// Customers
app.get('/api/customers', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT 
         id::text AS id,
         name,
         account,
         phone,
         email,
         online,
         offline,
         lower_online AS "lowerOnline",
         lower_offline AS "lowerOffline",
         state,
         authorized_devices AS "authorizedDevices",
         space_capacity AS "spaceCapacity",
         address,
         to_char(account_period, 'YYYY-MM-DD') AS "accountPeriod",
         COALESCE(video_percent, 0) AS "videoPercent"
       FROM customers
       ORDER BY created_at DESC`
    );
    res.json(result.rows);
  } catch (e) {
    console.error('Get customers error:', e);
    res.status(500).json({ error: 'Failed to fetch customers' });
  }
});

app.post('/api/customers', async (req, res) => {
  try {
    const {
      name,
      account,
      phone,
      email,
      online,
      offline,
      lowerOnline,
      lowerOffline,
      state,
      authorizedDevices,
      spaceCapacity,
      address,
      accountPeriod,
      videoPercent
    } = req.body;
    if (!name || !account) {
      return res.status(400).json({ error: 'name and account are required' });
    }
    const id = uuidv4();
    await pool.query(
      `INSERT INTO customers (
         id, name, account, phone, email, online, offline, lower_online, lower_offline, state,
         authorized_devices, space_capacity, address, account_period, video_percent
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [
        id,
        name,
        account,
        phone || null,
        email || null,
        online ?? 0,
        offline ?? 0,
        lowerOnline ?? 0,
        lowerOffline ?? 0,
        state || 'Enabled',
        authorizedDevices || null,
        spaceCapacity || null,
        address || null,
        accountPeriod ? new Date(accountPeriod) : null,
        videoPercent ?? 0
      ]
    );
    res.status(201).json({ id });
  } catch (e) {
    console.error('Create customer error:', e);
    res.status(500).json({ error: 'Failed to create customer' });
  }
});

// Simple system logs listing (System page)
app.get('/api/system-logs', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT 
         id::text AS id,
         module,
         action,
         op_type AS "opType",
         ip,
         username,
         to_char(occurred_at, 'YYYY-MM-DD HH24:MI:SS') AS "time"
       FROM system_logs
       ORDER BY occurred_at DESC
       LIMIT 500`
    );
    res.json(result.rows);
  } catch (e) {
    console.error('Get system-logs error:', e);
    res.status(500).json({ error: 'Failed to fetch system logs' });
  }
});

// Seed Endpoint: Call this once to populate your DB from the frontend mock data
app.post('/api/seed', async (req, res) => {
  try {
    const { initialTreeData, mockPrograms, mockTasks, mockPlayStats } = req.body;
    const batch = db.batch();

    if (initialTreeData) {
      initialTreeData.forEach((item) => {
        const ref = db.collection('treeData').doc(item.id);
        batch.set(ref, item);
      });
    }

    if (mockPrograms) {
      mockPrograms.forEach((item) => {
        const ref = db.collection('programs').doc(item.id);
        batch.set(ref, item);
      });
    }

    if (mockTasks) {
      mockTasks.forEach((item) => {
        const ref = db.collection('tasks').doc(item.id);
        batch.set(ref, item);
      });
    }

    if (mockPlayStats) {
      mockPlayStats.forEach((item) => {
        const ref = db.collection('playStats').doc(item.id);
        batch.set(ref, item);
      });
    }

    await batch.commit();
    res.json({ message: 'Database seeded successfully' });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- Generic CRUD API (for all other collections) ----------

// Create document
app.post('/api/data/:collection', async (req, res) => {
  try {
    const { collection } = req.params;
    const data = req.body;
    const docRef = await db.collection(collection).add({
      ...data,
      createdAt: new Date(),
      updatedAt: new Date()
    });
    res.status(201).json({ id: docRef.id });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// List documents
app.get('/api/data/:collection', async (req, res) => {
  try {
    const { collection } = req.params;
    const snapshot = await db.collection(collection).get();
    const items = [];
    snapshot.forEach((doc) => {
      items.push({ id: doc.id, ...doc.data() });
    });
    res.json(items);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Get single document
app.get('/api/data/:collection/:id', async (req, res) => {
  try {
    const { collection, id } = req.params;
    const docRef = db.collection(collection).doc(id);
    const doc = await docRef.get();
    if (!doc.exists) {
      return res.status(404).json({ error: 'Document not found' });
    }
    res.json({ id: doc.id, ...doc.data() });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Update document
app.patch('/api/data/:collection/:id', async (req, res) => {
  try {
    const { collection, id } = req.params;
    const data = req.body;
    const docRef = db.collection(collection).doc(id);
    await docRef.update({
      ...data,
      updatedAt: new Date()
    });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Delete document
app.delete('/api/data/:collection/:id', async (req, res) => {
  try {
    const { collection, id } = req.params;
    await db.collection(collection).doc(id).delete();
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- Video APIs (upload, list, get, delete) ----------

// Upload video (multipart/form-data, field name "video") - stored on local disk + PostgreSQL
app.post('/api/videos', upload.single('video'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No video file provided' });

    const { originalname, mimetype, size, filename, path: filePath } = req.file;
    const { title, description, tags, programName } = req.body;

    const videoId = uuidv4();
    const relativeUrl = `/uploads/videos/${filename}`;
    
    // FIX: Instead of localhost, use the IP/Host the client used to reach the server
    const host = req.get('host'); 
    const fullUrl = `${req.protocol}://${host}${relativeUrl}`;

    await pool.query(
      `INSERT INTO videos (id, title, description, tags, url, local_path, mime_type, size, program_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [videoId, title || originalname, description || '', tags ? tags.split(',') : null, fullUrl, filePath, mimetype, size, programName || null]
    );

    await pool.query(
      `INSERT INTO schedules (id, video_url, display_id, status, start_time, end_time, program_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [uuidv4(), fullUrl, `canvas-${videoId}`, 'active', new Date(), null, programName || null]
    );

    res.status(201).json({ id: videoId, url: fullUrl });
  } catch (e) {
    console.error('Upload video error:', e);
    res.status(500).json({ error: 'Failed to upload video' });
  }
});

// List videos from PostgreSQL
app.get('/api/videos', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, title, description, tags, url, mime_type AS "mimeType", size, program_name AS "programName", created_at AS "createdAt" FROM videos ORDER BY created_at DESC'
    );
    res.json(result.rows);
  } catch (e) {
    console.error('List videos error:', e);
    res.status(500).json({ error: 'Failed to list videos' });
  }
});

// Get single video from PostgreSQL
app.get('/api/videos/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query(
      'SELECT id, title, description, tags, url, mime_type AS "mimeType", size, program_name AS "programName", created_at AS "createdAt" FROM videos WHERE id = $1',
      [id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Video not found' });
    }
    res.json(result.rows[0]);
  } catch (e) {
    console.error('Get video error:', e);
    res.status(500).json({ error: 'Failed to get video' });
  }
});

// Delete video (metadata + local file)
app.delete('/api/videos/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query('SELECT local_path FROM videos WHERE id = $1', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Video not found' });
    }

    const localPath = result.rows[0].local_path;
    if (localPath && fs.existsSync(localPath)) {
      fs.unlinkSync(localPath);
    }

    await pool.query('DELETE FROM videos WHERE id = $1', [id]);

    res.json({ success: true });
  } catch (e) {
    console.error('Delete video error:', e);
    res.status(500).json({ error: 'Failed to delete video' });
  }
});

app.get('/api/schedules', async (req, res) => {
  try {
    const { programName, deviceId } = req.query;
    const where = [];
    const params = [];
    if (programName) {
      params.push(programName);
      where.push(`program_name = $${params.length}`);
    }
    if (deviceId) {
      params.push(deviceId);
      where.push(`device_id = $${params.length}`);
    }
    const sql = `
      SELECT 
        id,
        video_url AS "videoUrl",
        display_id AS "displayId",
        status,
        start_time AS "startTime",
        end_time AS "endTime",
        program_name AS "programName",
        device_id AS "deviceId",
        created_at AS "createdAt"
      FROM schedules
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at DESC
    `;
    const result = await pool.query(sql, params);
    res.json(result.rows);
  } catch (e) {
    console.error('List schedules error:', e);
    res.status(500).json({ error: 'Failed to list schedules' });
  }
});

app.post('/api/schedules', async (req, res) => {
  try {
    const { videoUrl, displayId, status, startTime, endTime, programName, deviceId } = req.body;
    if (!videoUrl) {
      return res.status(400).json({ error: 'videoUrl is required' });
    }
    const id = uuidv4();
    await pool.query(
      `INSERT INTO schedules
       (id, video_url, display_id, status, start_time, end_time, program_name, device_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        id,
        videoUrl,
        displayId || null,
        status || 'active',
        startTime ? new Date(startTime) : new Date(),
        endTime ? new Date(endTime) : null,
        programName || null,
        deviceId || null
      ]
    );
    res.status(201).json({ id });
  } catch (e) {
    console.error('Create schedule error:', e);
    res.status(500).json({ error: 'Failed to create schedule' });
  }
});

// Add PATCH endpoint for schedules
app.patch('/api/schedules/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { videoUrl, displayId, status, startTime, endTime, programName, deviceId } = req.body;
    
    // Build dynamic update query
    const updates = [];
    const params = [];
    let paramIndex = 1;

    if (videoUrl !== undefined) {
      updates.push(`video_url = $${paramIndex++}`);
      params.push(videoUrl);
    }
    if (displayId !== undefined) {
      updates.push(`display_id = $${paramIndex++}`);
      params.push(displayId);
    }
    if (status !== undefined) {
      updates.push(`status = $${paramIndex++}`);
      params.push(status);
    }
    if (startTime !== undefined) {
      updates.push(`start_time = $${paramIndex++}`);
      params.push(new Date(startTime));
    }
    if (endTime !== undefined) {
      updates.push(`end_time = $${paramIndex++}`);
      params.push(endTime ? new Date(endTime) : null);
    }
    if (programName !== undefined) {
      updates.push(`program_name = $${paramIndex++}`);
      params.push(programName);
    }
    if (deviceId !== undefined) {
      updates.push(`device_id = $${paramIndex++}`);
      params.push(deviceId);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    params.push(id); // Add id as the last parameter
    const sql = `
      UPDATE schedules
      SET ${updates.join(', ')}, updated_at = NOW()
      WHERE id = $${paramIndex}
    `;

    const result = await pool.query(sql, params);
    
    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'Schedule not found' });
    }

    res.json({ success: true });
  } catch (e) {
    console.error('Update schedule error:', e);
    res.status(500).json({ error: 'Failed to update schedule' });
  }
});

// Add DELETE endpoint for schedules
app.delete('/api/schedules/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query('DELETE FROM schedules WHERE id = $1', [id]);
    
    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'Schedule not found' });
    }

    res.json({ success: true });
  } catch (e) {
    console.error('Delete schedule error:', e);
    res.status(500).json({ error: 'Failed to delete schedule' });
  }
});

app.listen(port, () => {
  console.log(`🚀 Server running at http://localhost:${port}`);
}).on('error', (err) => {
  console.error('Server listen error:', err);
});
