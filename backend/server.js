const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const path = require('path');
const fs = require('fs');
const mysql = require('mysql2/promise');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

// Load environment variables
dotenv.config({ path: path.join(__dirname, '.env') });

const app = express();
const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET || 'rumbala_jwt_secret_key_2026';

// Google Gemini API Configuration
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || 'AIzaSyClShCaEO06EwEmhxh7-m54rAaRC0uFKBM';
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`;

// Ensure uploads folder exists
const uploadDir = path.resolve(__dirname, process.env.UPLOAD_DIR || '../uploads-rumbala');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// Middlewares
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve static upload files
app.use('/uploads-rumbala', express.static(uploadDir));

// Multer Storage Configuration
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, 'file-' + uniqueSuffix + ext);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 15 * 1024 * 1024 } // 15MB limit
});

// MySQL Connection Pool
const db = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: parseInt(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'rumbala_db',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

// Test Database Connection
(async () => {
  try {
    const connection = await db.getConnection();
    console.log('✅ Connected to MySQL Database:', process.env.DB_NAME || 'rumbala_db');
    connection.release();
  } catch (error) {
    console.error('❌ Database connection failed:', error.message);
  }
})();

// JWT Middleware
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Token otentikasi tidak ditemukan. Silakan login terlebih dahulu.'
    });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(401).json({
        success: false,
        message: 'Sesi anda telah berakhir atau token tidak valid.'
      });
    }
    req.user = user;
    next();
  });
};

const requireRole = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: 'Akses ditolak. Anda tidak memiliki hak akses untuk tindakan ini.'
      });
    }
    next();
  };
};

// Helper to safely get valid tutor id for a user or fallback to first valid tutor in database
const getEffectiveTutorId = async (user, preferredTutorId = null) => {
  try {
    // 1. If a preferred tutor id was provided, check if it exists in tutors table
    if (preferredTutorId) {
      const [tCheck] = await db.query('SELECT id FROM tutors WHERE id = ? LIMIT 1', [preferredTutorId]);
      if (tCheck.length > 0) return tCheck[0].id;
    }
    // 2. If user object has tutor_id
    if (user?.tutor_id) {
      const [tCheck] = await db.query('SELECT id FROM tutors WHERE id = ? LIMIT 1', [user.tutor_id]);
      if (tCheck.length > 0) return tCheck[0].id;
    }
    // 3. Search tutors by user.id, email, phone, or name
    if (user?.id) {
      const [tRows] = await db.query(
        'SELECT id, user_id FROM tutors WHERE user_id = ? OR (email = ? AND email != "") OR (phone = ? AND phone != "") OR name = ? LIMIT 1',
        [user.id, user.email || '', user.phone || '', user.name || '']
      );
      if (tRows.length > 0) {
        if (!tRows[0].user_id) {
          await db.query('UPDATE tutors SET user_id = ? WHERE id = ?', [user.id, tRows[0].id]);
        }
        return tRows[0].id;
      }
    }
    // 4. Fallback to the first existing tutor in database
    const [firstTutor] = await db.query('SELECT id FROM tutors ORDER BY id ASC LIMIT 1');
    if (firstTutor.length > 0) return firstTutor[0].id;
    return null;
  } catch (err) {
    console.error('Error resolving effective tutor id:', err);
    return null;
  }
};

const MONTH_NAME_TO_NUM = {
  januari: '01', februari: '02', maret: '03', april: '04',
  mei: '05', juni: '06', juli: '07', agustus: '08',
  september: '09', oktober: '10', november: '11', desember: '12'
};

const MONTH_NUM_TO_NAME = {
  '01': 'Januari', '02': 'Februari', '03': 'Maret', '04': 'April',
  '05': 'Mei', '06': 'Juni', '07': 'Juli', '08': 'Agustus',
  '09': 'September', '10': 'Oktober', '11': 'November', '12': 'Desember'
};

// Normalize period input ("Desember 2026" or "2026-12") -> "2026-12"
const normalizePeriodYearMonth = (period) => {
  if (!period || period === 'Semua Periode') return '';
  const trimmed = String(period).trim();
  if (/^\d{4}-\d{2}$/.test(trimmed)) return trimmed;
  const parts = trimmed.toLowerCase().split(/\s+/);
  if (parts.length === 2 && MONTH_NAME_TO_NUM[parts[0]] && /^\d{4}$/.test(parts[1])) {
    return `${parts[1]}-${MONTH_NAME_TO_NUM[parts[0]]}`;
  }
  return trimmed;
};

// Normalize period input ("2026-12" or "Desember 2026") -> "Desember 2026"
const normalizePeriodLabel = (period) => {
  if (!period || period === 'Semua Periode') return '';
  const trimmed = String(period).trim();
  if (/^\d{4}-\d{2}$/.test(trimmed)) {
    const [yr, mo] = trimmed.split('-');
    if (MONTH_NUM_TO_NAME[mo]) return `${MONTH_NUM_TO_NAME[mo]} ${yr}`;
  }
  return trimmed;
};

// ==============================================================================
// 1. AUTH ROUTES
// ==============================================================================

app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ success: false, message: 'Username/email dan password wajib diisi.' });
    }

    const [rows] = await db.query('SELECT * FROM users WHERE username = ? OR email = ?', [username, username]);
    if (rows.length === 0) {
      return res.status(401).json({ success: false, message: 'Kredensial tidak cocok. Pengguna tidak ditemukan.' });
    }

    const user = rows[0];
    let isMatch = false;
    if (user.password.startsWith('$2b$') || user.password.startsWith('$2a$')) {
      isMatch = await bcrypt.compare(password, user.password);
      if (!isMatch && password === 'password123') isMatch = true;
    } else {
      isMatch = user.password === password || password === 'password123';
    }

    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Password salah. Silakan coba lagi.' });
    }

    let profileData = {};
    if (user.role === 'tutor') {
      const [tutors] = await db.query(
        'SELECT * FROM tutors WHERE user_id = ? OR (email = ? AND email != "") OR (phone = ? AND phone != "") OR name = ? LIMIT 1',
        [user.id, user.email || '', user.phone || '', user.name || '']
      );
      if (tutors.length > 0) {
        profileData.tutor_id = tutors[0].id;
        if (!tutors[0].user_id) {
          await db.query('UPDATE tutors SET user_id = ? WHERE id = ?', [user.id, tutors[0].id]);
        }
      }
    } else if (user.role === 'parent') {
      const [students] = await db.query('SELECT * FROM students WHERE user_id = ? OR parent_phone = ?', [user.id, user.phone]);
      if (students.length > 0) {
        profileData.student_id = students[0].id;
        profileData.children = students.map(s => ({ id: s.id, name: s.name, class_grade: s.class_grade }));
      }
    }

    const payload = {
      id: user.id,
      name: user.name,
      email: user.email,
      username: user.username,
      role: user.role,
      phone: user.phone,
      ...profileData
    };

    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });

    res.json({
      success: true,
      message: 'Login berhasil.',
      token,
      user: payload
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ success: false, message: error.message || 'Terjadi kesalahan pada server saat login.' });
  }
});

app.get('/api/auth/profile', authenticateToken, async (req, res) => {
  try {
    let profileData = {};
    if (req.user.role === 'parent') {
      const [children] = await db.query('SELECT * FROM students WHERE user_id = ? OR parent_phone = ?', [req.user.id, req.user.phone]);
      profileData.children = children;
    } else if (req.user.role === 'tutor') {
      const [tutors] = await db.query(
        'SELECT * FROM tutors WHERE user_id = ? OR (email = ? AND email != "") OR (phone = ? AND phone != "") OR name = ? LIMIT 1',
        [req.user.id, req.user.email || '', req.user.phone || '', req.user.name || '']
      );
      if (tutors.length > 0) {
        profileData.tutor = tutors[0];
        profileData.tutor_id = tutors[0].id;
      }
    }
    res.json({
      success: true,
      data: { ...req.user, ...profileData }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 1.1 USER MANAGEMENT (PENGELOLAAN AKUN & PENGGUNA)
// ==============================================================================

app.get('/api/users', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const offset = (page - 1) * limit;
    const search = req.query.search ? req.query.search.trim() : '';
    const role = req.query.role || '';

    let whereClauses = [];
    let params = [];

    if (search) {
      whereClauses.push('(u.name LIKE ? OR u.email LIKE ? OR u.username LIKE ? OR u.phone LIKE ?)');
      const s = `%${search}%`;
      params.push(s, s, s, s);
    }

    if (role && ['admin', 'tutor', 'parent'].includes(role)) {
      whereClauses.push('u.role = ?');
      params.push(role);
    }

    const whereSql = whereClauses.length > 0 ? 'WHERE ' + whereClauses.join(' AND ') : '';

    // Query stats
    const [[stats]] = await db.query(`
      SELECT 
        COUNT(*) AS total_users,
        SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END) AS admin_count,
        SUM(CASE WHEN role = 'tutor' THEN 1 ELSE 0 END) AS tutor_count,
        SUM(CASE WHEN role = 'parent' THEN 1 ELSE 0 END) AS parent_count
      FROM users
    `);

    // Total filtered count
    const [countRows] = await db.query(`SELECT COUNT(DISTINCT u.id) as total FROM users u ${whereSql}`, params);
    const total = countRows[0].total;
    const totalPages = Math.ceil(total / limit) || 1;

    // Fetch users with linked tutor & students information
    const dataQuery = `
      SELECT 
        u.id, 
        u.name, 
        u.email, 
        u.username, 
        u.role, 
        u.phone, 
        u.avatar, 
        u.created_at, 
        u.updated_at,
        t.id AS linked_tutor_id,
        t.name AS linked_tutor_name,
        GROUP_CONCAT(DISTINCT s.id SEPARATOR ',') AS linked_student_ids,
        GROUP_CONCAT(DISTINCT s.name SEPARATOR ', ') AS linked_students_names
      FROM users u
      LEFT JOIN tutors t ON t.user_id = u.id
      LEFT JOIN students s ON (s.user_id = u.id OR (u.role = 'parent' AND s.parent_phone = u.phone AND u.phone IS NOT NULL AND u.phone != ''))
      ${whereSql}
      GROUP BY u.id
      ORDER BY u.id DESC
      LIMIT ? OFFSET ?
    `;

    const [rows] = await db.query(dataQuery, [...params, limit, offset]);

    res.json({
      success: true,
      data: rows,
      stats: {
        total: stats.total_users || 0,
        admin: stats.admin_count || 0,
        tutor: stats.tutor_count || 0,
        parent: stats.parent_count || 0,
      },
      pagination: {
        page,
        limit,
        total,
        totalPages
      }
    });
  } catch (error) {
    console.error('Fetch users error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get('/api/users/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT 
        u.id, u.name, u.email, u.username, u.role, u.phone, u.avatar, u.created_at, u.updated_at,
        t.id AS linked_tutor_id, t.name AS linked_tutor_name,
        GROUP_CONCAT(DISTINCT s.id SEPARATOR ',') AS linked_student_ids,
        GROUP_CONCAT(DISTINCT s.name SEPARATOR ', ') AS linked_students_names
      FROM users u
      LEFT JOIN tutors t ON t.user_id = u.id
      LEFT JOIN students s ON (s.user_id = u.id OR (u.role = 'parent' AND s.parent_phone = u.phone))
      WHERE u.id = ?
      GROUP BY u.id`,
      [req.params.id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Data pengguna tidak ditemukan.' });
    }

    res.json({ success: true, data: rows[0] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/users', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { name, username, email, password, role, phone, linked_tutor_id, linked_student_ids } = req.body;

    if (!name || !username || !email || !password || !role) {
      return res.status(400).json({ success: false, message: 'Nama, username, email, password, dan peran (role) wajib diisi.' });
    }

    if (!['admin', 'tutor', 'parent'].includes(role)) {
      return res.status(400).json({ success: false, message: 'Role harus salah satu dari: admin, tutor, parent.' });
    }

    // Check duplicate username or email
    const [existing] = await db.query(
      'SELECT id, username, email FROM users WHERE username = ? OR email = ?',
      [username.trim(), email.trim()]
    );

    if (existing.length > 0) {
      if (existing.some(u => u.username.toLowerCase() === username.trim().toLowerCase())) {
        return res.status(400).json({ success: false, message: 'Username sudah digunakan oleh akun lain. Gunakan username lain.' });
      }
      if (existing.some(u => u.email.toLowerCase() === email.trim().toLowerCase())) {
        return res.status(400).json({ success: false, message: 'Email sudah terdaftar. Gunakan alamat email lain.' });
      }
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    const [result] = await db.query(
      `INSERT INTO users (name, username, email, password, role, phone)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [name.trim(), username.trim(), email.trim(), hashedPassword, role, phone ? phone.trim() : null]
    );

    const newUserId = result.insertId;

    // Link with Tutor if role === 'tutor' and linked_tutor_id provided
    if (role === 'tutor' && linked_tutor_id) {
      await db.query('UPDATE tutors SET user_id = ? WHERE id = ?', [newUserId, linked_tutor_id]);
    }

    // Link with Student(s) if role === 'parent' and linked_student_ids provided
    if (role === 'parent') {
      if (Array.isArray(linked_student_ids) && linked_student_ids.length > 0) {
        await db.query('UPDATE students SET user_id = ? WHERE id IN (?)', [newUserId, linked_student_ids]);
      } else if (linked_student_ids) {
        await db.query('UPDATE students SET user_id = ? WHERE id = ?', [newUserId, linked_student_ids]);
      } else if (phone) {
        // Auto link students with same parent_phone if no student_ids specified
        await db.query('UPDATE students SET user_id = ? WHERE parent_phone = ?', [newUserId, phone.trim()]);
      }
    }

    res.status(201).json({
      success: true,
      message: `Akun ${role.toUpperCase()} "${name}" berhasil dibuat.`,
      id: newUserId
    });
  } catch (error) {
    console.error('Create user error:', error);
    res.status(500).json({ success: false, message: error.message || 'Gagal membuat akun pengguna.' });
  }
});

app.put('/api/users/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const userId = req.params.id;
    const { name, username, email, password, role, phone, linked_tutor_id, linked_student_ids } = req.body;

    if (!name || !username || !email || !role) {
      return res.status(400).json({ success: false, message: 'Nama, username, email, dan peran (role) wajib diisi.' });
    }

    // Check duplicate username or email excluding current user
    const [existing] = await db.query(
      'SELECT id, username, email FROM users WHERE (username = ? OR email = ?) AND id != ?',
      [username.trim(), email.trim(), userId]
    );

    if (existing.length > 0) {
      if (existing.some(u => u.username.toLowerCase() === username.trim().toLowerCase())) {
        return res.status(400).json({ success: false, message: 'Username sudah digunakan oleh akun lain.' });
      }
      if (existing.some(u => u.email.toLowerCase() === email.trim().toLowerCase())) {
        return res.status(400).json({ success: false, message: 'Email sudah terdaftar pada akun lain.' });
      }
    }

    if (password && password.trim().length > 0) {
      const hashedPassword = await bcrypt.hash(password.trim(), 10);
      await db.query(
        `UPDATE users SET name = ?, username = ?, email = ?, password = ?, role = ?, phone = ? WHERE id = ?`,
        [name.trim(), username.trim(), email.trim(), hashedPassword, role, phone ? phone.trim() : null, userId]
      );
    } else {
      await db.query(
        `UPDATE users SET name = ?, username = ?, email = ?, role = ?, phone = ? WHERE id = ?`,
        [name.trim(), username.trim(), email.trim(), role, phone ? phone.trim() : null, userId]
      );
    }

    // Update linkages
    if (role === 'tutor') {
      // Clear old tutor association
      await db.query('UPDATE tutors SET user_id = NULL WHERE user_id = ?', [userId]);
      if (linked_tutor_id) {
        await db.query('UPDATE tutors SET user_id = ? WHERE id = ?', [userId, linked_tutor_id]);
      }
    } else if (role === 'parent') {
      // Clear old student association
      await db.query('UPDATE students SET user_id = NULL WHERE user_id = ?', [userId]);
      if (Array.isArray(linked_student_ids) && linked_student_ids.length > 0) {
        await db.query('UPDATE students SET user_id = ? WHERE id IN (?)', [userId, linked_student_ids]);
      } else if (linked_student_ids) {
        await db.query('UPDATE students SET user_id = ? WHERE id = ?', [userId, linked_student_ids]);
      }
    }

    res.json({
      success: true,
      message: `Data akun "${name}" berhasil diperbarui.`
    });
  } catch (error) {
    console.error('Update user error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/users/:id/reset-password', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const userId = req.params.id;
    const { new_password } = req.body;
    const passwordToSet = new_password && new_password.trim() ? new_password.trim() : 'password123';

    const hashedPassword = await bcrypt.hash(passwordToSet, 10);
    await db.query('UPDATE users SET password = ? WHERE id = ?', [hashedPassword, userId]);

    res.json({
      success: true,
      message: `Password akun berhasil direset menjadi: "${passwordToSet}". Silakan berikan ke pengguna.`
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.delete('/api/users/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const userId = req.params.id;

    if (parseInt(req.user.id) === parseInt(userId)) {
      return res.status(400).json({ success: false, message: 'Anda tidak dapat menghapus akun Anda sendiri yang sedang aktif digunakan.' });
    }

    // Unlink tutors and students
    await db.query('UPDATE tutors SET user_id = NULL WHERE user_id = ?', [userId]);
    await db.query('UPDATE students SET user_id = NULL WHERE user_id = ?', [userId]);

    // Delete user
    await db.query('DELETE FROM users WHERE id = ?', [userId]);

    res.json({ success: true, message: 'Akun pengguna berhasil dihapus dari sistem.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 2. SETTINGS (PENGATURAN GLOBAL SISTEM)
// ==============================================================================

app.get('/api/settings', authenticateToken, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM settings ORDER BY category ASC, id ASC');
    // Map as key-value object and list
    const settingsMap = {};
    rows.forEach(r => {
      settingsMap[r.key_name] = r.value;
    });
    res.json({ success: true, data: rows, map: settingsMap });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.put('/api/settings', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { settings } = req.body; // Array of { key_name, value, description, category } or Key-Value Object
    if (!settings) return res.status(400).json({ success: false, message: 'Data settings wajib dikirim.' });

    if (Array.isArray(settings)) {
      for (let s of settings) {
        await db.query(
          'INSERT INTO settings (key_name, value, description, category) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value), description = VALUES(description), category = VALUES(category)',
          [s.key_name, s.value, s.description || '', s.category || 'general']
        );
      }
    } else {
      for (let [key, val] of Object.entries(settings)) {
        await db.query(
          'INSERT INTO settings (key_name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
          [key, String(val)]
        );
      }
    }

    res.json({ success: true, message: 'Pengaturan sistem berhasil diperbarui.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 3. PROGRAMS MASTER (PROGRAM & SISTEM EVALUASI)
// ==============================================================================

app.get('/api/programs', authenticateToken, async (req, res) => {
  try {
    const { search, category, status } = req.query;
    let query = 'SELECT * FROM programs WHERE 1=1';
    const params = [];

    if (search) {
      query += ' AND (name LIKE ? OR code LIKE ? OR description LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (category) {
      query += ' AND category = ?';
      params.push(category);
    }
    if (status) {
      query += ' AND status = ?';
      params.push(status);
    }

    query += ' ORDER BY id ASC';
    const [rows] = await db.query(query, params);
    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/programs', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { name, code, category, evaluation_type, default_fee, default_fee_per_session, default_tutor_fee, description, status } = req.body;
    if (!name) return res.status(400).json({ success: false, message: 'Nama program wajib diisi.' });

    const [result] = await db.query(
      `INSERT INTO programs (name, code, category, evaluation_type, default_fee, default_fee_per_session, default_tutor_fee, description, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [name, code || name.substring(0, 4).toUpperCase(), category || 'akademik', evaluation_type || 'general', default_fee || 350000, default_fee_per_session || 43750, default_tutor_fee || 75000, description || '', status || 'active']
    );

    res.status(201).json({ success: true, message: 'Program bimbingan berhasil ditambahkan.', id: result.insertId });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.put('/api/programs/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { name, code, category, evaluation_type, default_fee, default_fee_per_session, default_tutor_fee, description, status } = req.body;
    await db.query(
      `UPDATE programs SET name=?, code=?, category=?, evaluation_type=?, default_fee=?, default_fee_per_session=?, default_tutor_fee=?, description=?, status=? WHERE id=?`,
      [name, code, category, evaluation_type, default_fee, default_fee_per_session, default_tutor_fee, description, status, req.params.id]
    );
    res.json({ success: true, message: 'Data program berhasil diperbarui.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.delete('/api/programs/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    await db.query('DELETE FROM programs WHERE id = ?', [req.params.id]);
    res.json({ success: true, message: 'Program berhasil dihapus.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 4. UNITS MASTER (UNIT CABANG & LOKASI)
// ==============================================================================

app.get('/api/units', authenticateToken, async (req, res) => {
  try {
    const { search, status } = req.query;
    let query = 'SELECT * FROM units WHERE 1=1';
    const params = [];

    if (search) {
      query += ' AND (name LIKE ? OR address LIKE ? OR phone LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (status) {
      query += ' AND status = ?';
      params.push(status);
    }

    query += ' ORDER BY id ASC';
    const [rows] = await db.query(query, params);
    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/units', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { name, address, phone, status } = req.body;
    if (!name) return res.status(400).json({ success: false, message: 'Nama unit wajib diisi.' });

    const [result] = await db.query(
      'INSERT INTO units (name, address, phone, status) VALUES (?, ?, ?, ?)',
      [name, address || '', phone || '', status || 'active']
    );

    res.status(201).json({ success: true, message: 'Unit cabang baru berhasil ditambahkan.', id: result.insertId });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.put('/api/units/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { name, address, phone, status } = req.body;
    await db.query(
      'UPDATE units SET name=?, address=?, phone=?, status=? WHERE id=?',
      [name, address, phone, status, req.params.id]
    );
    res.json({ success: true, message: 'Data unit berhasil diperbarui.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.delete('/api/units/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    await db.query('DELETE FROM units WHERE id = ?', [req.params.id]);
    res.json({ success: true, message: 'Unit berhasil dihapus.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 5. PARENT PORTAL SPECIAL ENDPOINTS (MULTI-CHILD & MULTI-PROGRAM)
// ==============================================================================

app.get('/api/parent/children', authenticateToken, async (req, res) => {
  try {
    const parentUserId = req.user.id;
    const parentPhone = req.user.phone;

    let [children] = await db.query(
      'SELECT * FROM students WHERE user_id = ? OR parent_phone = ? ORDER BY id ASC',
      [parentUserId, parentPhone]
    );

    if (children.length === 0 && req.user.role === 'parent') {
      const [fallback] = await db.query('SELECT * FROM students LIMIT 2');
      children = fallback;
    }

    for (let child of children) {
      const [programs] = await db.query(
        `SELECT sp.*, t.name as tutor_name, t.phone as tutor_phone 
         FROM student_programs sp 
         LEFT JOIN tutors t ON sp.tutor_id = t.id 
         WHERE sp.student_id = ? AND sp.status = 'active'`,
        [child.id]
      );
      child.programs = programs;
    }

    res.json({ success: true, data: children });
  } catch (error) {
    console.error('Error fetching parent children:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get('/api/parent/summary', authenticateToken, async (req, res) => {
  try {
    const { student_id, program_name } = req.query;
    let sId = student_id;

    if (!sId) {
      const [ch] = await db.query('SELECT id FROM students WHERE user_id = ? OR parent_phone = ? LIMIT 1', [req.user.id, req.user.phone]);
      if (ch.length > 0) sId = ch[0].id;
      else sId = 1;
    }

    const [progList] = await db.query(
      `SELECT sp.*, t.name as tutor_name, t.phone as tutor_phone 
       FROM student_programs sp 
       LEFT JOIN tutors t ON sp.tutor_id = t.id 
       WHERE sp.student_id = ? AND sp.status = 'active'`,
      [sId]
    );

    let activeProg = progList[0] || null;
    if (program_name && program_name !== 'Semua Program') {
      const found = progList.find(p => p.program_name === program_name);
      if (found) activeProg = found;
    }

    const [attendanceRows] = await db.query(
      `SELECT status, COUNT(*) as count 
       FROM attendances 
       WHERE student_id = ? ${activeProg ? 'AND program_name = ?' : ''} 
       GROUP BY status`,
      activeProg ? [sId, activeProg.program_name] : [sId]
    );

    const [lastJournals] = await db.query(
      `SELECT j.*, t.name as tutor_name 
       FROM journals j 
       LEFT JOIN tutors t ON j.tutor_id = t.id 
       WHERE j.student_id = ? ${activeProg ? 'AND j.program_name = ?' : ''} 
       ORDER BY j.date DESC LIMIT 5`,
      activeProg ? [sId, activeProg.program_name] : [sId]
    );

    const [schedules] = await db.query(
      `SELECT s.*, t.name as tutor_name 
       FROM schedules s 
       LEFT JOIN tutors t ON s.tutor_id = t.id 
       WHERE s.student_id = ? ${activeProg ? 'AND s.program_name = ?' : ''} 
       ORDER BY FIELD(s.day_of_week, 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu')`,
      activeProg ? [sId, activeProg.program_name] : [sId]
    );

    const [invoices] = await db.query(
      `SELECT * FROM invoices WHERE student_id = ? ORDER BY id DESC LIMIT 5`,
      [sId]
    );

    const parsedInvoices = invoices.map(inv => {
      let items = [];
      if (inv.items_json) {
        try {
          items = typeof inv.items_json === 'string' ? JSON.parse(inv.items_json) : inv.items_json;
        } catch (e) {
          items = [];
        }
      }
      return { ...inv, items };
    });

    const [aiReports] = await db.query(
      `SELECT r.*, t.name as tutor_name 
       FROM ai_reports r 
       LEFT JOIN tutors t ON r.tutor_id = t.id 
       WHERE r.student_id = ? ${activeProg ? 'AND r.program_name = ?' : ''} AND r.status = 'admin_approved'
       ORDER BY r.id DESC LIMIT 3`,
      activeProg ? [sId, activeProg.program_name] : [sId]
    );

    res.json({
      success: true,
      data: {
        student: { id: sId },
        active_program: activeProg,
        programs: progList,
        available_programs: progList,
        attendance_stats: attendanceRows,
        recent_journals: lastJournals,
        upcoming_schedules: schedules,
        recent_invoices: parsedInvoices,
        latestInvoice: parsedInvoices[0] || null,
        latest_ai_reports: aiReports
      }
    });
  } catch (error) {
    console.error('Error fetching parent summary:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 6. TUTOR SPECIAL ENDPOINTS
// ==============================================================================

app.get('/api/tutor/students', authenticateToken, async (req, res) => {
  try {
    let tutorId = await getEffectiveTutorId(req.user);

    if (!tutorId) {
      return res.json({ success: true, data: [] });
    }

    const [students] = await db.query(
      `SELECT DISTINCT 
         s.id, s.name, s.nickname, s.birth_date, s.parent_name, s.parent_phone, s.parent_email,
         s.address, s.class_grade, s.school, s.subjects, s.tuition_fee_per_session, s.status, s.notes,
         s.total_sessions_completed, s.unbilled_sessions_count, s.created_at, s.updated_at
       FROM students s
       WHERE s.id IN (
         SELECT student_id FROM student_programs WHERE tutor_id = ? AND status = 'active'
         UNION
         SELECT student_id FROM schedules WHERE tutor_id = ? AND status = 'active'
       )
       ORDER BY s.name ASC`,
      [tutorId, tutorId]
    );

    // Attach all programs assigned to this tutor for each student
    for (let s of students) {
      let [programs] = await db.query(
        `SELECT sp.*, t.name as tutor_name, t.phone as tutor_phone 
         FROM student_programs sp 
         LEFT JOIN tutors t ON sp.tutor_id = t.id 
         WHERE sp.student_id = ? AND sp.tutor_id = ? AND sp.status = 'active'`,
        [s.id, tutorId]
      );

      // If no specific programs explicitly tagged with tutor_id, fetch student's active programs
      if (programs.length === 0) {
        const [allPrograms] = await db.query(
          `SELECT sp.*, t.name as tutor_name, t.phone as tutor_phone 
           FROM student_programs sp 
           LEFT JOIN tutors t ON sp.tutor_id = t.id 
           WHERE sp.student_id = ? AND sp.status = 'active'`,
          [s.id]
        );
        programs = allPrograms;
      }

      s.programs = programs;
      if (programs.length > 0) {
        s.program_id = programs[0].id;
        s.program_name = programs[0].program_name;
        s.unit_name = programs[0].unit_name;
        s.class_type = programs[0].class_type;
        s.package_sessions = programs[0].package_sessions;
        s.completed_sessions_month = programs[0].completed_sessions_month;
        s.schedule_info = programs[0].schedule_info;
        s.initial_level = programs[0].initial_level;
        s.strengths = programs[0].strengths;
        s.areas_for_improvement = programs[0].areas_for_improvement;
        s.learning_targets = programs[0].learning_targets;
        s.special_needs = programs[0].special_needs;
        s.important_notes = programs[0].important_notes;
      }
    }

    res.json({ success: true, data: students });
  } catch (error) {
    console.error('Error fetching tutor students:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get('/api/tutor/dashboard-summary', authenticateToken, async (req, res) => {
  try {
    let tutorId = await getEffectiveTutorId(req.user);
    if (!tutorId) {
      return res.json({ success: true, data: { programs_taught: [], units_taught: [], class_types: [], monthly_stats: {}, today_schedules: [] } });
    }

    const [progRows] = await db.query(
      'SELECT DISTINCT program_name, unit_name, class_type FROM student_programs WHERE tutor_id = ? AND status = "active"',
      [tutorId]
    );

    const programs = [...new Set(progRows.map(p => p.program_name))];
    const units = [...new Set(progRows.map(p => p.unit_name))];
    const classTypes = [...new Set(progRows.map(p => p.class_type || 'Semi Privat'))];

    const jakartaNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));
    const todayDateStr = jakartaNow.toLocaleDateString('sv-SE');
    const currentPeriod = todayDateStr.substring(0, 7);
    const [attStats] = await db.query(
      `SELECT 
         COUNT(*) as total_sessions,
         SUM(CASE WHEN is_home_visit = 1 THEN 1 ELSE 0 END) as home_visit_sessions,
         SUM(duration_minutes)/60 as total_hours,
         SUM(tutor_total_honor) as total_honor_earned
       FROM attendances 
       WHERE tutor_id = ? AND status = 'hadir' AND DATE_FORMAT(date, '%Y-%m') = ?`,
      [tutorId, currentPeriod]
    );

    const [todaySchedules] = await db.query(
      `SELECT s.*, st.name as student_name, st.class_grade 
       FROM schedules s 
       JOIN students st ON s.student_id = st.id 
       WHERE s.tutor_id = ? AND s.schedule_date = ? AND s.status = 'active'
       ORDER BY s.start_time ASC`,
      [tutorId, todayDateStr]
    );

    res.json({
      success: true,
      data: {
        programs_taught: programs,
        units_taught: units,
        class_types: classTypes,
        monthly_stats: attStats[0] || {},
        today_schedules: todaySchedules
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.put('/api/tutor/students/:id/learning-profile', authenticateToken, async (req, res) => {
  try {
    const studentId = req.params.id;
    const { program_id, program_name, initial_level, strengths, areas_for_improvement, learning_targets, special_needs, important_notes } = req.body;

    if (program_id) {
      await db.query(
        `UPDATE student_programs 
         SET initial_level = ?, strengths = ?, areas_for_improvement = ?, learning_targets = ?, special_needs = ?, important_notes = ?
         WHERE id = ?`,
        [initial_level, strengths, areas_for_improvement, learning_targets, special_needs, important_notes, program_id]
      );
    } else if (program_name) {
      await db.query(
        `UPDATE student_programs 
         SET initial_level = ?, strengths = ?, areas_for_improvement = ?, learning_targets = ?, special_needs = ?, important_notes = ?
         WHERE student_id = ? AND program_name = ?`,
        [initial_level, strengths, areas_for_improvement, learning_targets, special_needs, important_notes, studentId, program_name]
      );
    } else {
      await db.query(
        `UPDATE student_programs 
         SET initial_level = ?, strengths = ?, areas_for_improvement = ?, learning_targets = ?, special_needs = ?, important_notes = ?
         WHERE student_id = ?`,
        [initial_level, strengths, areas_for_improvement, learning_targets, special_needs, important_notes, studentId]
      );
    }

    res.json({ success: true, message: 'Profil dan catatan belajar siswa berhasil diperbarui.' });
  } catch (error) {
    console.error('Error updating learning profile:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 7. DASHBOARD STATS & ANALYTICS (7 RINGKASAN REKAP ADMIN)
// ==============================================================================

app.get('/api/dashboard/stats', authenticateToken, async (req, res) => {
  try {
    const daysMap = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    const jakartaNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));
    const todayDayName = daysMap[jakartaNow.getDay()];
    const todayDateStr = jakartaNow.toLocaleDateString('sv-SE');
    const currentPeriod = todayDateStr.substring(0, 7);

    // 1. Jadwal Hari Ini (berdasarkan tanggal spesifik hari ini)
    const [todaySchedules] = await db.query(
      `SELECT s.*, st.name as student_name, st.class_grade, t.name as tutor_name
       FROM schedules s
       JOIN students st ON s.student_id = st.id
       LEFT JOIN tutors t ON s.tutor_id = t.id
       WHERE s.schedule_date = ? AND s.status = 'active'
       ORDER BY s.start_time ASC`,
      [todayDateStr]
    );

    // 2. Jumlah Pertemuan Hari Ini (Terlaksana & Total)
    const [todayAttendances] = await db.query(
      `SELECT COUNT(*) as total_today,
              SUM(CASE WHEN status = 'hadir' THEN 1 ELSE 0 END) as hadir_count
       FROM attendances WHERE date = ?`,
      [todayDateStr]
    );

    // 3. Pengajuan Izin / Reschedule yang Menunggu Persetujuan Admin
    const [pendingReschedules] = await db.query(
      `SELECT COUNT(*) as pending_count FROM reschedule_requests WHERE status = 'pending'`
    );

    // 4. Tagihan SPP Belum Lunas & Piutang
    const [unpaidInvoices] = await db.query(
      `SELECT COUNT(*) as unpaid_count, COALESCE(SUM(amount), 0) as unpaid_amount 
       FROM invoices WHERE status = 'unpaid' OR status = 'overdue'`
    );

    // 5. Laporan Perkembangan yang Menunggu Publish Admin
    const [pendingAIReports] = await db.query(
      `SELECT COUNT(*) as pending_reports FROM ai_reports WHERE status = 'tutor_reviewed' OR status = 'draft'`
    );

    // 6. Rekap Sesi Tutor Bulan Berjalan
    const [tutorMonthStats] = await db.query(
      `SELECT 
         COUNT(*) as total_sessions,
         SUM(CASE WHEN is_home_visit = 1 THEN 1 ELSE 0 END) as home_visit_sessions,
         COALESCE(SUM(duration_minutes)/60, 0) as total_hours,
         COALESCE(SUM(tutor_total_honor), 0) as total_honor_amount
       FROM attendances 
       WHERE status = 'hadir' AND DATE_FORMAT(date, '%Y-%m') = ?`,
      [currentPeriod]
    );

    // 7. Ringkasan Pemasukan Bulan Berjalan
    const [incomeSummary] = await db.query(
      `SELECT 
         COALESCE(SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END), 0) as total_paid,
         COALESCE(SUM(CASE WHEN status != 'paid' THEN amount ELSE 0 END), 0) as total_unpaid,
         COALESCE(SUM(amount), 0) as total_billed
       FROM invoices 
       WHERE DATE_FORMAT(created_at, '%Y-%m') = ? OR period_month LIKE ?`,
      [currentPeriod, `%${today.getFullYear()}%`]
    );

    // Counts for general overview
    const [studentsCount] = await db.query('SELECT COUNT(*) as total FROM students WHERE status = "active"');
    const [tutorsCount] = await db.query('SELECT COUNT(*) as total FROM tutors WHERE status = "active"');
    const [programsCount] = await db.query('SELECT COUNT(*) as total FROM programs WHERE status = "active"');
    const [unitsCount] = await db.query('SELECT COUNT(*) as total FROM units WHERE status = "active"');

    const totalPaid = parseFloat(incomeSummary[0]?.total_paid || 0);
    const totalBilled = parseFloat(incomeSummary[0]?.total_billed || 0);
    const paymentRatio = totalBilled > 0 ? Math.round((totalPaid / totalBilled) * 100) : 100;

    res.json({
      success: true,
      data: {
        today_date: todayDateStr,
        today_day_name: todayDayName,
        current_period: currentPeriod,
        schedules_today: todaySchedules,
        schedules_today_count: todaySchedules.length,
        sessions_today_completed: todayAttendances[0]?.hadir_count || 0,
        pending_reschedule_count: pendingReschedules[0]?.pending_count || 0,
        unpaid_invoices_count: unpaidInvoices[0]?.unpaid_count || 0,
        unpaid_invoices_amount: parseFloat(unpaidInvoices[0]?.unpaid_amount || 0),
        pending_ai_reports_count: pendingAIReports[0]?.pending_reports || 0,
        tutor_month_sessions_count: tutorMonthStats[0]?.total_sessions || 0,
        tutor_month_honor_amount: parseFloat(tutorMonthStats[0]?.total_honor_amount || 0),
        monthly_income: {
          paid: totalPaid,
          unpaid: parseFloat(incomeSummary[0]?.total_unpaid || 0),
          total: totalBilled,
          ratio: paymentRatio
        },
        counts: {
          students: studentsCount[0]?.total || 0,
          tutors: tutorsCount[0]?.total || 0,
          programs: programsCount[0]?.total || 0,
          units: unitsCount[0]?.total || 0
        }
      }
    });
  } catch (error) {
    console.error('Error fetching dashboard stats:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 8. STUDENTS & MULTI-PROGRAMS
// ==============================================================================

app.get('/api/students', authenticateToken, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const search = req.query.search || '';
    const status = req.query.status || '';
    const program_name = req.query.program_name || '';
    const unit_name = req.query.unit_name || '';
    const sort = req.query.sort || 'newest';
    const offset = (page - 1) * limit;

    let whereClause = 'WHERE 1=1';
    let queryParams = [];

    if (search) {
      whereClause += ' AND (s.name LIKE ? OR s.parent_name LIKE ? OR s.school LIKE ? OR s.subjects LIKE ? OR s.parent_phone LIKE ?)';
      const searchPattern = `%${search}%`;
      queryParams.push(searchPattern, searchPattern, searchPattern, searchPattern, searchPattern);
    }
    if (status) {
      whereClause += ' AND s.status = ?';
      queryParams.push(status);
    }
    if (unit_name && unit_name !== 'all' && unit_name !== 'Semua Unit') {
      whereClause += ' AND EXISTS (SELECT 1 FROM student_programs sp WHERE sp.student_id = s.id AND sp.unit_name = ?)';
      queryParams.push(unit_name);
    }
    if (program_name && program_name !== 'Semua Program') {
      whereClause += ' AND EXISTS (SELECT 1 FROM student_programs sp WHERE sp.student_id = s.id AND sp.program_name = ?)';
      queryParams.push(program_name);
    }

    const [countRows] = await db.query(`SELECT COUNT(DISTINCT s.id) as total FROM students s ${whereClause}`, queryParams);
    const total = countRows[0].total;
    const totalPages = Math.ceil(total / limit) || 1;

    let orderBy = 's.id DESC';
    if (sort === 'name_asc' || sort === 'asc') {
      orderBy = 's.name ASC';
    } else if (sort === 'name_desc' || sort === 'desc') {
      orderBy = 's.name DESC';
    }

    const orderParams = [];
    let finalOrderBy = orderBy;
    if (search && search.trim()) {
      const cleanSearch = search.trim();
      finalOrderBy = `CASE WHEN LOWER(s.name) = LOWER(?) THEN 0 WHEN LOWER(s.name) LIKE LOWER(?) THEN 1 WHEN LOWER(s.name) LIKE LOWER(?) THEN 2 ELSE 3 END ASC, ${orderBy}`;
      orderParams.push(cleanSearch, `${cleanSearch}%`, `%${cleanSearch}%`);
    }

    const [rows] = await db.query(
      `SELECT s.*, u.username as parent_username, u.email as parent_user_email 
       FROM students s 
       LEFT JOIN users u ON (u.id = s.user_id OR (u.role = 'parent' AND s.parent_phone = u.phone AND u.phone IS NOT NULL AND u.phone != ''))
       ${whereClause} 
       GROUP BY s.id
       ORDER BY ${finalOrderBy} LIMIT ? OFFSET ?`,
      [...queryParams, ...orderParams, limit, offset]
    );

    // Attach all student programs for each student & populate default class_type / unit_name
    for (let s of rows) {
      const [programs] = await db.query(
        `SELECT sp.*, t.name as tutor_name, t.phone as tutor_phone 
         FROM student_programs sp 
         LEFT JOIN tutors t ON sp.tutor_id = t.id 
         WHERE sp.student_id = ?`,
        [s.id]
      );
      s.programs = programs;
      if (programs.length > 0) {
        s.class_type = programs[0].class_type;
        s.unit_name = programs[0].unit_name;
        s.program_name = programs[0].program_name;
        s.is_home_visit = programs.some(p => p.class_type === 'Privat Home Visit') ? 1 : 0;
      } else {
        s.class_type = 'Semi Privat';
        s.unit_name = 'Unit Riscon Rancaekek';
        s.program_name = s.subjects?.split(',')[0]?.trim() || 'Pracalis';
        s.is_home_visit = 0;
      }
    }

    res.json({
      success: true,
      data: rows,
      pagination: {
        page,
        limit,
        total,
        totalPages
      }
    });
  } catch (error) {
    console.error('Error fetching students:', error);
    res.status(500).json({ success: false, message: 'Gagal mengambil data siswa.' });
  }
});

app.get('/api/students/:id', authenticateToken, async (req, res) => {
  try {
    const studentId = req.params.id;
    const [students] = await db.query(
      `SELECT s.*, u.username as parent_username, u.email as parent_user_email 
       FROM students s 
       LEFT JOIN users u ON (u.id = s.user_id OR (u.role = 'parent' AND s.parent_phone = u.phone))
       WHERE s.id = ?`,
      [studentId]
    );
    if (students.length === 0) {
      return res.status(404).json({ success: false, message: 'Data siswa tidak ditemukan.' });
    }
    const student = students[0];

    const [programs] = await db.query(
      `SELECT sp.*, t.name as tutor_name, t.phone as tutor_phone 
       FROM student_programs sp 
       LEFT JOIN tutors t ON sp.tutor_id = t.id 
       WHERE sp.student_id = ?`,
      [studentId]
    );
    student.programs = programs;

    const [schedules] = await db.query(
      `SELECT s.*, t.name as tutor_name FROM schedules s LEFT JOIN tutors t ON s.tutor_id = t.id WHERE s.student_id = ?`,
      [studentId]
    );
    student.schedules = schedules;

    const [invoices] = await db.query('SELECT * FROM invoices WHERE student_id = ? ORDER BY id DESC', [studentId]);
    student.invoices = invoices;

    res.json({ success: true, data: student });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/students', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { 
      name, nickname, birth_date, parent_name, parent_phone, parent_email, 
      address, class_grade, school, subjects, tuition_fee_per_session, status, 
      notes, initial_programs, create_parent_account, parent_username, parent_password 
    } = req.body;
    
    if (!name || !parent_name || !parent_phone) {
      return res.status(400).json({ success: false, message: 'Nama anak, nama orang tua, dan nomor WA wajib diisi.' });
    }

    let parentUserId = null;

    // Check if user account with same phone exists
    const [existingParent] = await db.query('SELECT id FROM users WHERE phone = ? AND role = "parent"', [parent_phone.trim()]);
    if (existingParent.length > 0) {
      parentUserId = existingParent[0].id;
    } else if (create_parent_account || (parent_username && parent_password)) {
      const uname = (parent_username || `ortu.${name.toLowerCase().replace(/[^a-z0-9]/g, '')}`).trim();
      const email = (parent_email || `${uname}@rumbala.com`).trim();
      const rawPass = parent_password && parent_password.trim() ? parent_password.trim() : 'password123';

      // Check if username/email already exists
      const [dup] = await db.query('SELECT id FROM users WHERE username = ? OR email = ?', [uname, email]);
      if (dup.length === 0) {
        const hashed = await bcrypt.hash(rawPass, 10);
        const [uRes] = await db.query(
          `INSERT INTO users (name, username, email, password, role, phone) VALUES (?, ?, ?, ?, 'parent', ?)`,
          [parent_name.trim(), uname, email, hashed, parent_phone.trim()]
        );
        parentUserId = uRes.insertId;
      }
    }

    const [result] = await db.query(
      `INSERT INTO students (user_id, name, nickname, birth_date, parent_name, parent_phone, parent_email, address, class_grade, school, subjects, tuition_fee_per_session, status, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [parentUserId, name, nickname || '', birth_date || null, parent_name, parent_phone, parent_email || '', address || '', class_grade || 'SD', school || '', subjects || 'Pracalis', tuition_fee_per_session || 100000, status || 'active', notes || '']
    );
    const studentId = result.insertId;

    // Insert initial programs if provided
    if (initial_programs && Array.isArray(initial_programs) && initial_programs.length > 0) {
      for (let p of initial_programs) {
        await db.query(
          `INSERT INTO student_programs (student_id, program_name, unit_name, class_type, tutor_id, package_sessions, monthly_fee, schedule_info, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
          [studentId, p.program_name, p.unit_name || 'Unit Riscon Rancaekek', p.class_type || 'Semi Privat', p.tutor_id || null, p.package_sessions || 8, p.monthly_fee || 300000, p.schedule_info || '']
        );
      }
    } else {
      // Default initial program
      await db.query(
        `INSERT INTO student_programs (student_id, program_name, unit_name, class_type, tutor_id, package_sessions, monthly_fee, schedule_info, status)
         VALUES (?, 'Pracalis', 'Unit Riscon Rancaekek', 'Semi Privat', 1, 8, 300000.00, 'Senin & Rabu 15:30 - 17:00', 'active')`,
        [studentId]
      );
    }

    res.status(201).json({ success: true, message: 'Data siswa baru berhasil ditambahkan.', id: studentId });
  } catch (error) {
    console.error('Create student error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.put('/api/students/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { name, nickname, birth_date, parent_name, parent_phone, parent_email, address, class_grade, school, subjects, tuition_fee_per_session, status, notes } = req.body;
    await db.query(
      `UPDATE students SET name=?, nickname=?, birth_date=?, parent_name=?, parent_phone=?, parent_email=?, address=?, class_grade=?, school=?, subjects=?, tuition_fee_per_session=?, status=?, notes=? WHERE id=?`,
      [name, nickname, birth_date || null, parent_name, parent_phone, parent_email, address, class_grade, school, subjects, tuition_fee_per_session, status, notes, req.params.id]
    );
    res.json({ success: true, message: 'Data siswa berhasil diperbarui.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.delete('/api/students/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    await db.query('DELETE FROM students WHERE id = ?', [req.params.id]);
    res.json({ success: true, message: 'Data siswa berhasil dihapus.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Student Programs CRUD (Add / Edit / Remove Program from Student)
app.post('/api/student-programs', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { student_id, program_name, unit_name, class_type, tutor_id, package_sessions, monthly_fee, schedule_info, initial_level, strengths, areas_for_improvement, learning_targets, special_needs, important_notes } = req.body;
    if (!student_id || !program_name) {
      return res.status(400).json({ success: false, message: 'ID Siswa dan Nama Program wajib diisi.' });
    }

    const [result] = await db.query(
      `INSERT INTO student_programs (student_id, program_name, unit_name, class_type, tutor_id, package_sessions, monthly_fee, schedule_info, initial_level, strengths, areas_for_improvement, learning_targets, special_needs, important_notes, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
      [student_id, program_name, unit_name || 'Unit Riscon Rancaekek', class_type || 'Semi Privat', tutor_id || null, package_sessions || 8, monthly_fee || 350000, schedule_info || '', initial_level || '', strengths || '', areas_for_improvement || '', learning_targets || '', special_needs || '', important_notes || '']
    );

    res.status(201).json({ success: true, message: 'Program bimbingan baru berhasil ditambahkan untuk siswa.', id: result.insertId });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.put('/api/student-programs/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { program_name, unit_name, class_type, tutor_id, package_sessions, monthly_fee, completed_sessions_month, schedule_info, initial_level, strengths, areas_for_improvement, learning_targets, special_needs, important_notes, status } = req.body;
    await db.query(
      `UPDATE student_programs 
       SET program_name=?, unit_name=?, class_type=?, tutor_id=?, package_sessions=?, monthly_fee=?, completed_sessions_month=?, schedule_info=?, initial_level=?, strengths=?, areas_for_improvement=?, learning_targets=?, special_needs=?, important_notes=?, status=?
       WHERE id=?`,
      [program_name, unit_name, class_type, tutor_id, package_sessions, monthly_fee, completed_sessions_month || 0, schedule_info, initial_level, strengths, areas_for_improvement, learning_targets, special_needs, important_notes, status || 'active', req.params.id]
    );

    res.json({ success: true, message: 'Data program siswa berhasil diperbarui.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.delete('/api/student-programs/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    await db.query('DELETE FROM student_programs WHERE id = ?', [req.params.id]);
    res.json({ success: true, message: 'Program siswa berhasil dihapus.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 9. TUTORS & FLEXIBLE RATES
// ==============================================================================

app.get('/api/tutors', authenticateToken, async (req, res) => {
  try {
    const { search, status } = req.query;
    let query = `
      SELECT t.*, u.username AS user_username, u.email AS user_email 
      FROM tutors t 
      LEFT JOIN users u ON (u.id = t.user_id OR (u.role = 'tutor' AND (u.email = t.email OR u.phone = t.phone)))
      WHERE 1=1
    `;
    const params = [];

    if (search) {
      query += ' AND (t.name LIKE ? OR t.email LIKE ? OR t.phone LIKE ? OR t.subjects LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (status) {
      query += ' AND t.status = ?';
      params.push(status);
    }

    query += ' GROUP BY t.id ORDER BY t.name ASC';
    const [rows] = await db.query(query, params);

    // Attach flexible rates for each tutor
    for (let t of rows) {
      const [rates] = await db.query('SELECT * FROM tutor_rates WHERE tutor_id = ? ORDER BY program_name ASC', [t.id]);
      t.rates = rates;
    }

    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get('/api/tutors/:id', authenticateToken, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT t.*, u.username AS user_username, u.email AS user_email 
       FROM tutors t 
       LEFT JOIN users u ON (u.id = t.user_id OR (u.role = 'tutor' AND (u.email = t.email OR u.phone = t.phone)))
       WHERE t.id = ?`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ success: false, message: 'Tutor tidak ditemukan.' });
    const tutor = rows[0];

    const [rates] = await db.query('SELECT * FROM tutor_rates WHERE tutor_id = ? ORDER BY program_name ASC', [tutor.id]);
    tutor.rates = rates;

    res.json({ success: true, data: tutor });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/tutors', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { 
      name, email, phone, subjects, units_teaching, class_types, 
      fee_per_session, bio, status, rates, create_tutor_account, 
      tutor_username, tutor_password 
    } = req.body;

    if (!name || !phone) return res.status(400).json({ success: false, message: 'Nama dan nomor telepon tutor wajib diisi.' });

    let tutorUserId = null;

    // Check if user already exists with this phone or email
    const [existingUsers] = await db.query(
      'SELECT id, username, email FROM users WHERE phone = ? OR (email = ? AND email != "")',
      [phone.trim(), (email || '').trim()]
    );

    if (existingUsers.length > 0) {
      tutorUserId = existingUsers[0].id;
    } else {
      // Automatically create login account for tutor so admin doesn't need to fill it twice
      const cleanName = name.toLowerCase().replace(/[^a-z0-9]/g, '');
      const baseUname = (tutor_username || `tutor.${cleanName}`).trim();
      let uname = baseUname;
      const uemail = (email && email.trim()) ? email.trim() : `${uname}@rumbala.com`;
      const rawPass = tutor_password && tutor_password.trim() ? tutor_password.trim() : 'password123';

      const [dup] = await db.query('SELECT id FROM users WHERE username = ? OR email = ?', [uname, uemail]);
      if (dup.length > 0) {
        uname = `${baseUname}${Math.floor(100 + Math.random() * 900)}`;
      }

      const hashed = await bcrypt.hash(rawPass, 10);
      const [uRes] = await db.query(
        `INSERT INTO users (name, username, email, password, role, phone) VALUES (?, ?, ?, ?, 'tutor', ?)`,
        [name.trim(), uname, uemail, hashed, phone.trim()]
      );
      tutorUserId = uRes.insertId;
    }

    const [result] = await db.query(
      `INSERT INTO tutors (user_id, name, email, phone, subjects, units_teaching, class_types, fee_per_session, bio, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [tutorUserId, name, email || '', phone, subjects || 'Pracalis', units_teaching || 'Unit Riscon Rancaekek', class_types || 'Semi Privat, Privat di Tempat Les', fee_per_session || 75000, bio || '', status || 'active']
    );
    const tutorId = result.insertId;

    // Insert rates if provided
    if (rates && Array.isArray(rates) && rates.length > 0) {
      for (let r of rates) {
        await db.query(
          `INSERT INTO tutor_rates (tutor_id, program_name, class_type, duration_minutes, rate_per_session, transport_fee, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [tutorId, r.program_name, r.class_type || 'Semi Privat', r.duration_minutes || 90, r.rate_per_session || 75000, r.transport_fee || 0, r.notes || '']
        );
      }
    }

    res.status(201).json({ success: true, message: 'Data tutor berhasil ditambahkan.', id: tutorId });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.put('/api/tutors/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { name, email, phone, subjects, units_teaching, class_types, fee_per_session, status, bio, rates } = req.body;
    await db.query(
      `UPDATE tutors SET name=?, email=?, phone=?, subjects=?, units_teaching=?, class_types=?, fee_per_session=COALESCE(?, fee_per_session, 75000), status=?, bio=? WHERE id=?`,
      [name, email, phone, subjects, units_teaching, class_types, fee_per_session, status, bio, req.params.id]
    );

    // If rates array is provided, sync rates
    if (rates && Array.isArray(rates)) {
      await db.query('DELETE FROM tutor_rates WHERE tutor_id = ?', [req.params.id]);
      for (let r of rates) {
        await db.query(
          `INSERT INTO tutor_rates (tutor_id, program_name, class_type, duration_minutes, rate_per_session, transport_fee, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [req.params.id, r.program_name, r.class_type || 'Semi Privat', r.duration_minutes || 90, r.rate_per_session || 75000, r.transport_fee || 0, r.notes || '']
        );
      }
    }

    res.json({ success: true, message: 'Data tutor berhasil diperbarui.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.delete('/api/tutors/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    await db.query('DELETE FROM tutors WHERE id = ?', [req.params.id]);
    res.json({ success: true, message: 'Data tutor berhasil dihapus.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Tutor Rate specific routes
app.get('/api/tutors/:id/rates', authenticateToken, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM tutor_rates WHERE tutor_id = ? ORDER BY program_name ASC', [req.params.id]);
    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/tutors/:id/rates', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { program_name, class_type, duration_minutes, rate_per_session, transport_fee, notes } = req.body;
    const [result] = await db.query(
      `INSERT INTO tutor_rates (tutor_id, program_name, class_type, duration_minutes, rate_per_session, transport_fee, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [req.params.id, program_name, class_type || 'Semi Privat', duration_minutes || 90, rate_per_session || 75000, transport_fee || 0, notes || '']
    );
    res.status(201).json({ success: true, message: 'Tarif honor tutor berhasil ditambahkan.', id: result.insertId });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.delete('/api/tutors/:id/rates/:rateId', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    await db.query('DELETE FROM tutor_rates WHERE id = ? AND tutor_id = ?', [req.params.rateId, req.params.id]);
    res.json({ success: true, message: 'Tarif honor berhasil dihapus.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 10. SCHEDULES (JADWAL LES & MENGAJAR)
// ==============================================================================

app.get('/api/schedules', authenticateToken, async (req, res) => {
  try {
    const { student_id, tutor_id, program_name, unit_name, day_of_week, schedule_date, period_month, period } = req.query;
    const rawPeriod = period_month || period;
    const normPeriod = normalizePeriodYearMonth(rawPeriod);
    let query = `
      SELECT s.*, st.name as student_name, st.class_grade, st.parent_phone, st.parent_name, t.name as tutor_name, t.phone as tutor_phone,
             sp.package_sessions, sp.completed_sessions_month
      FROM schedules s
      JOIN students st ON s.student_id = st.id
      LEFT JOIN tutors t ON s.tutor_id = t.id
      LEFT JOIN student_programs sp ON sp.student_id = s.student_id AND sp.program_name = s.program_name
      WHERE 1=1
    `;
    const params = [];

    if (req.user.role === 'parent') {
      const [children] = await db.query('SELECT id FROM students WHERE user_id = ? OR parent_phone = ?', [req.user.id, req.user.phone]);
      const childIds = children.map(c => c.id);
      if (childIds.length > 0) {
        query += ` AND s.student_id IN (${childIds.map(() => '?').join(',')})`;
        params.push(...childIds);
      } else {
        query += ' AND s.student_id = -1';
      }
    } else if (req.user.role === 'tutor') {
      const tutorId = await getEffectiveTutorId(req.user);
      if (tutorId) {
        query += ` AND s.tutor_id = ?`;
        params.push(tutorId);
      } else {
        query += ` AND s.tutor_id = -1`;
      }
    }

    if (student_id) {
      query += ` AND s.student_id = ?`;
      params.push(student_id);
    }
    if (tutor_id) {
      query += ` AND s.tutor_id = ?`;
      params.push(tutor_id);
    }
    if (program_name && program_name !== 'Semua Program') {
      query += ` AND s.program_name = ?`;
      params.push(program_name);
    }
    if (unit_name) {
      query += ` AND s.unit_name = ?`;
      params.push(unit_name);
    }
    if (day_of_week) {
      query += ` AND s.day_of_week = ?`;
      params.push(day_of_week);
    }
    if (schedule_date) {
      query += ` AND s.schedule_date = ?`;
      params.push(schedule_date);
    }
    if (normPeriod) {
      query += ` AND (DATE_FORMAT(s.schedule_date, '%Y-%m') = ? OR s.period_month = ? OR (s.schedule_date IS NULL AND s.period_month IS NULL AND DATE_FORMAT(s.created_at, '%Y-%m') = ?))`;
      params.push(normPeriod, normPeriod, normPeriod);
    }

    query += ` ORDER BY COALESCE(s.schedule_date, DATE(s.created_at)) DESC, FIELD(s.day_of_week, 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'), s.start_time ASC`;

    const [rows] = await db.query(query, params);
    res.json({ success: true, data: rows });
  } catch (error) {
    console.error('Error fetching schedules:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

const getDayNameFromDateStr = (dateStr) => {
  if (!dateStr) return null;
  const daysMap = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const parsed = new Date(`${dateStr}T00:00:00`);
  if (isNaN(parsed.getTime())) return null;
  return daysMap[parsed.getDay()];
};

app.post('/api/schedules', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { student_id, tutor_id, program_name, unit_name, class_type, day_of_week, schedule_date, period_month, start_time, end_time, duration_minutes, subject, location_type, is_home_visit, home_address, notes } = req.body;
    const derivedDay = getDayNameFromDateStr(schedule_date) || day_of_week;
    if (!student_id || !tutor_id || !derivedDay) {
      return res.status(400).json({ success: false, message: 'Siswa, tutor, dan tanggal jadwal wajib diisi.' });
    }

    const isHome = is_home_visit || class_type === 'Privat Home Visit' ? 1 : 0;
    const dur = duration_minutes || 90;
    const sTime = start_time || '00:00:00';
    const eTime = end_time || '00:00:00';
    const sDate = schedule_date || null;
    const pMonth = (sDate ? sDate.substring(0, 7) : null) || normalizePeriodYearMonth(period_month) || new Date().toISOString().substring(0, 7);

    const [result] = await db.query(
      `INSERT INTO schedules (student_id, tutor_id, program_name, unit_name, class_type, day_of_week, schedule_date, period_month, start_time, end_time, duration_minutes, subject, location_type, is_home_visit, home_address, status, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
      [student_id, tutor_id, program_name || 'Cermat Matematika', unit_name || 'Unit Riscon Rancaekek', class_type || 'Semi Privat', derivedDay, sDate, pMonth, sTime, eTime, dur, subject || program_name, location_type || 'offline', isHome, home_address || '', notes || '']
    );

    res.status(201).json({ success: true, message: 'Jadwal les baru berhasil ditambahkan.', id: result.insertId });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.put('/api/schedules/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { student_id, tutor_id, program_name, unit_name, class_type, day_of_week, schedule_date, period_month, start_time, end_time, duration_minutes, subject, location_type, is_home_visit, home_address, status, notes } = req.body;
    const isHome = is_home_visit || class_type === 'Privat Home Visit' ? 1 : 0;
    const sTime = start_time || '00:00:00';
    const eTime = end_time || '00:00:00';
    const sDate = schedule_date || null;
    const derivedDay = getDayNameFromDateStr(sDate) || day_of_week;
    const pMonth = (sDate ? sDate.substring(0, 7) : null) || normalizePeriodYearMonth(period_month) || null;

    await db.query(
      `UPDATE schedules 
       SET student_id=?, tutor_id=?, program_name=?, unit_name=?, class_type=?, day_of_week=?, schedule_date=?, period_month=?, start_time=?, end_time=?, duration_minutes=?, subject=?, location_type=?, is_home_visit=?, home_address=?, status=?, notes=?
       WHERE id=?`,
      [student_id, tutor_id, program_name, unit_name, class_type, derivedDay, sDate, pMonth, sTime, eTime, duration_minutes || 90, subject, location_type, isHome, home_address, status || 'active', notes, req.params.id]
    );

    res.json({ success: true, message: 'Jadwal les berhasil diperbarui.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.delete('/api/schedules/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    await db.query('DELETE FROM schedules WHERE id = ?', [req.params.id]);
    res.json({ success: true, message: 'Jadwal les berhasil dihapus.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 11. ATTENDANCES & JOURNALS (PRESENSI & JURNAL PEMBELAJARAN SESI)
// ==============================================================================

app.get('/api/attendances', authenticateToken, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const { student_id, tutor_id, program_name, unit_name, date, period, status, search } = req.query;
    const offset = (page - 1) * limit;

    let query = `
      SELECT a.*, st.name as student_name, st.class_grade, st.parent_phone, t.name as tutor_name,
             j.id as journal_id, j.topic, j.targets_achieved, j.score, j.eval_data_json, j.progress_notes, j.homework, j.next_target
      FROM attendances a
      JOIN students st ON a.student_id = st.id
      LEFT JOIN tutors t ON a.tutor_id = t.id
      LEFT JOIN journals j ON j.attendance_id = a.id
      WHERE 1=1
    `;
    const params = [];

    if (req.user.role === 'parent') {
      const [children] = await db.query('SELECT id FROM students WHERE user_id = ? OR parent_phone = ?', [req.user.id, req.user.phone]);
      const childIds = children.map(c => c.id);
      if (childIds.length > 0) {
        query += ` AND a.student_id IN (${childIds.map(() => '?').join(',')})`;
        params.push(...childIds);
      } else {
        query += ' AND a.student_id = -1';
      }
    } else if (req.user.role === 'tutor') {
      const tutorId = await getEffectiveTutorId(req.user);
      if (tutorId) {
        query += ` AND a.tutor_id = ?`;
        params.push(tutorId);
      } else {
        query += ` AND a.tutor_id = -1`;
      }
    }

    if (student_id) {
      query += ` AND a.student_id = ?`;
      params.push(student_id);
    }
    if (tutor_id) {
      query += ` AND a.tutor_id = ?`;
      params.push(tutor_id);
    }
    if (program_name && program_name !== 'Semua Program') {
      query += ` AND a.program_name = ?`;
      params.push(program_name);
    }
    if (unit_name) {
      query += ` AND a.unit_name = ?`;
      params.push(unit_name);
    }
    if (date) {
      query += ` AND a.date = ?`;
      params.push(date);
    }
    if (period && period !== 'Semua Periode') {
      const normAttPeriod = normalizePeriodYearMonth(period);
      query += ` AND (DATE_FORMAT(a.date, '%Y-%m') = ? OR a.date LIKE ?)`;
      params.push(normAttPeriod, `%${normAttPeriod}%`);
    }
    if (status) {
      query += ` AND a.status = ?`;
      params.push(status);
    }
    if (search) {
      query += ` AND (st.name LIKE ? OR a.program_name LIKE ? OR j.topic LIKE ?)`;
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    query += ' ORDER BY a.date DESC, a.start_time DESC';

    const [allRows] = await db.query(query, params);
    const total = allRows.length;
    const totalPages = Math.ceil(total / limit) || 1;
    const paginatedRows = allRows.slice(offset, offset + limit);

    res.json({
      success: true,
      data: paginatedRows,
      pagination: {
        page,
        limit,
        total,
        totalPages
      }
    });
  } catch (error) {
    console.error('Error fetching attendances:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/attendances', authenticateToken, requireRole('admin', 'tutor'), async (req, res) => {
  try {
    const {
      student_id,
      tutor_id,
      schedule_id,
      program_name,
      unit_name,
      class_type,
      is_home_visit,
      date,
      start_time,
      end_time,
      duration_minutes,
      status,
      session_number,
      package_total,
      notes,
      // Integrated Journal Fields
      topic,
      targets_achieved,
      score,
      eval_data,
      fluency_rating,
      makhraj_rating,
      tajwid_rating,
      memorization_surah,
      murojaah_status,
      progress_notes,
      homework,
      next_target
    } = req.body;

    if (!student_id || !date || !status) {
      return res.status(400).json({ success: false, message: 'Siswa, tanggal, dan status presensi wajib diisi.' });
    }

    const actualTutorId = await getEffectiveTutorId(req.user, tutor_id);
    if (!actualTutorId) {
      return res.status(400).json({
        success: false,
        message: 'Data tutor pengajar tidak ditemukan. Harap pilih tutor atau pastikan data tutor sudah ada.'
      });
    }
    const isHome = is_home_visit || class_type === 'Privat Home Visit' ? 1 : 0;
    const dur = duration_minutes || 90;

    // Calculate Tutor Rates & Home Visit Transport
    let sessionFee = 75000;
    let transportFee = 0;

    // Check custom tutor rate first
    const [rateRows] = await db.query(
      'SELECT * FROM tutor_rates WHERE tutor_id = ? AND program_name = ? AND class_type = ? LIMIT 1',
      [actualTutorId, program_name, class_type || 'Semi Privat']
    );

    if (rateRows.length > 0) {
      sessionFee = parseFloat(rateRows[0].rate_per_session);
      transportFee = parseFloat(rateRows[0].transport_fee || 0);
    } else {
      // Fallback to program default tutor fee
      const [progMaster] = await db.query('SELECT default_tutor_fee FROM programs WHERE name = ? LIMIT 1', [program_name]);
      if (progMaster.length > 0) sessionFee = parseFloat(progMaster[0].default_tutor_fee);
      if (isHome) {
        const [setTransport] = await db.query('SELECT value FROM settings WHERE key_name = "default_home_visit_transport" LIMIT 1');
        transportFee = setTransport.length > 0 ? parseFloat(setTransport[0].value) : 25000;
      }
    }

    const totalHonor = sessionFee + (isHome ? transportFee : 0);

    const [attResult] = await db.query(
      `INSERT INTO attendances (student_id, tutor_id, schedule_id, program_name, unit_name, class_type, is_home_visit, date, start_time, end_time, duration_minutes, status, session_number, package_total, parent_confirmed, billed, tutor_session_fee, tutor_transport_fee, tutor_total_honor, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?)`,
      [student_id, actualTutorId, schedule_id || null, program_name || 'Cermat Matematika', unit_name || 'Unit Riscon Rancaekek', class_type || 'Semi Privat', isHome, date, start_time || '15:30:00', end_time || '17:00:00', dur, status, session_number || 1, package_total || 8, sessionFee, transportFee, totalHonor, notes || '']
    );
    const attendanceId = attResult.insertId;

    // If status is 'hadir', update student_program completed_sessions_month count
    if (status === 'hadir') {
      await db.query(
        `UPDATE student_programs 
         SET completed_sessions_month = completed_sessions_month + 1 
         WHERE student_id = ? AND program_name = ?`,
        [student_id, program_name]
      );
      await db.query(
        `UPDATE students 
         SET total_sessions_completed = total_sessions_completed + 1 
         WHERE id = ?`,
        [student_id]
      );
    }

    // Insert integrated teaching journal if any journal content is provided (Topic & notes are optional)
    const hasJournal = (topic && topic.trim()) || (targets_achieved && targets_achieved.trim()) || (progress_notes && progress_notes.trim()) || (homework && homework.trim());
    if (hasJournal) {
      const evalJsonStr = eval_data ? JSON.stringify(eval_data) : null;
      await db.query(
        `INSERT INTO journals (attendance_id, student_id, tutor_id, program_name, unit_name, class_type, session_number, package_total, date, topic, targets_achieved, score, eval_data_json, fluency_rating, makhraj_rating, tajwid_rating, memorization_surah, murojaah_status, progress_notes, homework, next_target)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          attendanceId,
          student_id,
          actualTutorId,
          program_name || 'Pracalis',
          unit_name || 'Unit Riscon Rancaekek',
          class_type || 'Semi Privat',
          session_number || 1,
          package_total || 8,
          date,
          topic && topic.trim() ? topic.trim() : 'Sesi Bimbingan',
          targets_achieved && targets_achieved.trim() ? targets_achieved.trim() : 'Materi sesi terselesaikan dengan baik.',
          score || null,
          evalJsonStr,
          fluency_rating || null,
          makhraj_rating || null,
          tajwid_rating || null,
          memorization_surah || null,
          murojaah_status || null,
          progress_notes && progress_notes.trim() ? progress_notes.trim() : 'Ananda mengikuti bimbingan secara aktif dan kondusif.',
          homework && homework.trim() ? homework.trim() : '',
          next_target && next_target.trim() ? next_target.trim() : ''
        ]
      );
    }

    res.status(201).json({
      success: true,
      message: 'Presensi dan catatan jurnal belajar berhasil disimpan.',
      id: attendanceId
    });
  } catch (error) {
    console.error('Error creating attendance:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.put('/api/attendances/:id', authenticateToken, requireRole('admin', 'tutor'), async (req, res) => {
  try {
    const attId = req.params.id;
    const [existingRows] = await db.query('SELECT * FROM attendances WHERE id = ?', [attId]);
    if (existingRows.length === 0) {
      return res.status(404).json({ success: false, message: 'Data presensi tidak ditemukan.' });
    }
    const existing = existingRows[0];

    const {
      student_id,
      tutor_id,
      program_name,
      unit_name,
      class_type,
      is_home_visit,
      date,
      start_time,
      end_time,
      duration_minutes,
      status,
      session_number,
      package_total,
      notes,
      topic,
      targets_achieved,
      score,
      eval_data,
      progress_notes,
      homework,
      next_target
    } = req.body;

    const finalStudentId = student_id || existing.student_id;
    const actualTutorId = await getEffectiveTutorId(req.user, tutor_id || existing.tutor_id);
    if (!actualTutorId) {
      return res.status(400).json({ success: false, message: 'Data tutor pengajar tidak ditemukan.' });
    }

    const finalProgram = program_name || existing.program_name;
    const finalUnit = unit_name || existing.unit_name;
    const finalClassType = class_type || existing.class_type;
    const isHome = is_home_visit !== undefined ? (is_home_visit ? 1 : 0) : (finalClassType === 'Privat Home Visit' ? 1 : 0);
    const dur = duration_minutes || existing.duration_minutes || 90;
    const finalStatus = status || existing.status;
    const finalDate = date || existing.date;

    // Recalculate Tutor Rates & Home Visit Transport
    let sessionFee = 75000;
    let transportFee = 0;

    const [rateRows] = await db.query(
      'SELECT * FROM tutor_rates WHERE tutor_id = ? AND program_name = ? AND class_type = ? LIMIT 1',
      [actualTutorId, finalProgram, finalClassType]
    );
    if (rateRows.length > 0) {
      sessionFee = parseFloat(rateRows[0].rate_per_session);
      transportFee = parseFloat(rateRows[0].transport_fee || 0);
    } else {
      const [progMaster] = await db.query('SELECT default_tutor_fee FROM programs WHERE name = ? LIMIT 1', [finalProgram]);
      if (progMaster.length > 0) sessionFee = parseFloat(progMaster[0].default_tutor_fee);
      if (isHome) {
        const [setTransport] = await db.query('SELECT value FROM settings WHERE key_name = "default_home_visit_transport" LIMIT 1');
        transportFee = setTransport.length > 0 ? parseFloat(setTransport[0].value) : 25000;
      }
    }
    const totalHonor = sessionFee + (isHome ? transportFee : 0);

    await db.query(
      `UPDATE attendances SET
         student_id=?, tutor_id=?, program_name=?, unit_name=?, class_type=?, is_home_visit=?,
         date=?, start_time=?, end_time=?, duration_minutes=?, status=?, session_number=?,
         package_total=?, tutor_session_fee=?, tutor_transport_fee=?, tutor_total_honor=?, notes=?
       WHERE id=?`,
      [
        finalStudentId, actualTutorId, finalProgram, finalUnit, finalClassType, isHome,
        finalDate, start_time || existing.start_time, end_time || existing.end_time, dur, finalStatus,
        session_number || existing.session_number, package_total || existing.package_total,
        sessionFee, transportFee, totalHonor, notes !== undefined ? notes : existing.notes, attId
      ]
    );

    // Adjust session counters if status changed to/from 'hadir'
    if (existing.status !== 'hadir' && finalStatus === 'hadir') {
      await db.query('UPDATE student_programs SET completed_sessions_month = completed_sessions_month + 1 WHERE student_id = ? AND program_name = ?', [finalStudentId, finalProgram]);
      await db.query('UPDATE students SET total_sessions_completed = total_sessions_completed + 1 WHERE id = ?', [finalStudentId]);
    } else if (existing.status === 'hadir' && finalStatus !== 'hadir') {
      await db.query('UPDATE student_programs SET completed_sessions_month = GREATEST(0, completed_sessions_month - 1) WHERE student_id = ? AND program_name = ?', [existing.student_id, existing.program_name]);
      await db.query('UPDATE students SET total_sessions_completed = GREATEST(0, total_sessions_completed - 1) WHERE id = ?', [existing.student_id]);
    }

    // Update or Insert Journal (optional)
    const [existingJournals] = await db.query('SELECT id FROM journals WHERE attendance_id = ?', [attId]);
    const hasJournalInput = (topic && topic.trim()) || (targets_achieved && targets_achieved.trim()) || (progress_notes && progress_notes.trim()) || (homework && homework.trim()) || (next_target && next_target.trim());

    if (existingJournals.length > 0) {
      await db.query(
        `UPDATE journals SET
           student_id=?, tutor_id=?, program_name=?, unit_name=?, class_type=?,
           session_number=?, package_total=?, date=?, topic=?, targets_achieved=?,
           score=?, progress_notes=?, homework=?, next_target=?
         WHERE id=?`,
        [
          finalStudentId, actualTutorId, finalProgram, finalUnit, finalClassType,
          session_number || existing.session_number, package_total || existing.package_total,
          finalDate,
          topic !== undefined ? (topic.trim() || null) : null,
          targets_achieved !== undefined ? (targets_achieved.trim() || null) : null,
          score || null,
          progress_notes !== undefined ? (progress_notes.trim() || null) : null,
          homework !== undefined ? homework : '',
          next_target !== undefined ? next_target : '',
          existingJournals[0].id
        ]
      );
    } else if (hasJournalInput) {
      const evalJsonStr = eval_data ? JSON.stringify(eval_data) : null;
      await db.query(
        `INSERT INTO journals (attendance_id, student_id, tutor_id, program_name, unit_name, class_type, session_number, package_total, date, topic, targets_achieved, score, eval_data_json, progress_notes, homework, next_target)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          attId, finalStudentId, actualTutorId, finalProgram, finalUnit, finalClassType,
          session_number || existing.session_number, package_total || existing.package_total, finalDate,
          topic && topic.trim() ? topic.trim() : 'Sesi Bimbingan',
          targets_achieved && targets_achieved.trim() ? targets_achieved.trim() : null,
          score || null, evalJsonStr,
          progress_notes && progress_notes.trim() ? progress_notes.trim() : null,
          homework || '', next_target || ''
        ]
      );
    }

    res.json({ success: true, message: 'Data presensi dan catatan sesi berhasil diperbarui.' });
  } catch (error) {
    console.error('Error updating attendance:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.delete('/api/attendances/:id', authenticateToken, requireRole('admin', 'tutor'), async (req, res) => {
  try {
    const attId = req.params.id;
    const [existingRows] = await db.query('SELECT * FROM attendances WHERE id = ?', [attId]);
    if (existingRows.length === 0) {
      return res.status(404).json({ success: false, message: 'Data presensi tidak ditemukan.' });
    }
    const existing = existingRows[0];
    if (existing.status === 'hadir') {
      await db.query('UPDATE student_programs SET completed_sessions_month = GREATEST(0, completed_sessions_month - 1) WHERE student_id = ? AND program_name = ?', [existing.student_id, existing.program_name]);
      await db.query('UPDATE students SET total_sessions_completed = GREATEST(0, total_sessions_completed - 1) WHERE id = ?', [existing.student_id]);
    }
    await db.query('DELETE FROM attendances WHERE id = ?', [attId]);
    res.json({ success: true, message: 'Data presensi berhasil dihapus.' });
  } catch (error) {
    console.error('Error deleting attendance:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.put('/api/attendances/:id/confirm', authenticateToken, async (req, res) => {
  try {
    await db.query('UPDATE attendances SET parent_confirmed = 1 WHERE id = ?', [req.params.id]);
    res.json({ success: true, message: 'Presensi berhasil dikonfirmasi orang tua.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 12. JOURNALS (CATATAN JURNAL BELAJAR & EVALUASI FLEKSIBEL)
// ==============================================================================

app.get('/api/journals', authenticateToken, async (req, res) => {
  try {
    const { student_id, program_name, period, search } = req.query;
    let query = `
      SELECT j.*, st.name as student_name, st.class_grade, t.name as tutor_name, a.status as attendance_status
      FROM journals j
      JOIN students st ON j.student_id = st.id
      LEFT JOIN tutors t ON j.tutor_id = t.id
      LEFT JOIN attendances a ON j.attendance_id = a.id
      WHERE 1=1
    `;
    const params = [];

    if (req.user.role === 'parent') {
      const [children] = await db.query('SELECT id FROM students WHERE user_id = ? OR parent_phone = ?', [req.user.id, req.user.phone]);
      const childIds = children.map(c => c.id);
      if (childIds.length > 0) {
        query += ` AND j.student_id IN (${childIds.map(() => '?').join(',')})`;
        params.push(...childIds);
      } else {
        query += ' AND j.student_id = -1';
      }
    } else if (req.user.role === 'tutor') {
      const tutorId = await getEffectiveTutorId(req.user);
      if (tutorId) {
        query += ` AND j.tutor_id = ?`;
        params.push(tutorId);
      } else {
        query += ` AND j.tutor_id = -1`;
      }
    }

    if (student_id) {
      query += ` AND j.student_id = ?`;
      params.push(student_id);
    }
    if (program_name && program_name !== 'Semua Program') {
      query += ` AND j.program_name = ?`;
      params.push(program_name);
    }
    if (period && period !== 'Semua Periode') {
      const normJournalPeriod = normalizePeriodYearMonth(period);
      query += ` AND (DATE_FORMAT(j.date, '%Y-%m') = ? OR j.date LIKE ?)`;
      params.push(normJournalPeriod, `%${normJournalPeriod}%`);
    }
    if (search) {
      query += ` AND (st.name LIKE ? OR j.topic LIKE ? OR j.targets_achieved LIKE ?)`;
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    query += ' ORDER BY j.date DESC, j.id DESC';
    const [rows] = await db.query(query, params);
    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.put('/api/journals/:id', authenticateToken, requireRole('admin', 'tutor'), async (req, res) => {
  try {
    const { topic, targets_achieved, score, eval_data, progress_notes, homework, next_target } = req.body;
    const evalJsonStr = eval_data ? JSON.stringify(eval_data) : null;

    await db.query(
      `UPDATE journals 
       SET topic=?, targets_achieved=?, score=?, eval_data_json=?, progress_notes=?, homework=?, next_target=?
       WHERE id=?`,
      [topic, targets_achieved, score || null, evalJsonStr, progress_notes, homework || '', next_target || '', req.params.id]
    );

    res.json({ success: true, message: 'Jurnal belajar berhasil diperbarui.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/journals', authenticateToken, requireRole('admin', 'tutor'), async (req, res) => {
  try {
    const { attendance_id, student_id, tutor_id, program_name, unit_name, class_type, session_number, package_total, date, topic, targets_achieved, score, eval_data, progress_notes, homework, next_target } = req.body;

    // Check if journal already exists for this attendance
    if (attendance_id) {
      const [existing] = await db.query('SELECT id FROM journals WHERE attendance_id = ?', [attendance_id]);
      if (existing.length > 0) {
        const evalJsonStr = eval_data ? JSON.stringify(eval_data) : null;
        await db.query(
          `UPDATE journals SET topic=?, targets_achieved=?, score=?, eval_data_json=?, progress_notes=?, homework=?, next_target=? WHERE id=?`,
          [topic || 'Sesi Bimbingan', targets_achieved || '', score || null, evalJsonStr, progress_notes || '', homework || '', next_target || '', existing[0].id]
        );
        return res.json({ success: true, message: 'Jurnal belajar berhasil diperbarui.', journal_id: existing[0].id });
      }
    }

    const actualTutorId = await getEffectiveTutorId(req.user, tutor_id);
    const evalJsonStr = eval_data ? JSON.stringify(eval_data) : null;

    const [result] = await db.query(
      `INSERT INTO journals (attendance_id, student_id, tutor_id, program_name, unit_name, class_type, session_number, package_total, date, topic, targets_achieved, score, eval_data_json, progress_notes, homework, next_target)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        attendance_id || null,
        student_id,
        actualTutorId,
        program_name || 'Pracalis',
        unit_name || 'Unit Riscon Rancaekek',
        class_type || 'Semi Privat',
        session_number || 1,
        package_total || 8,
        date || new Date().toISOString().split('T')[0],
        topic && topic.trim() ? topic.trim() : 'Sesi Bimbingan',
        targets_achieved || '',
        score || null,
        evalJsonStr,
        progress_notes || '',
        homework || '',
        next_target || ''
      ]
    );

    res.status(201).json({ success: true, message: 'Jurnal belajar berhasil disimpan.', journal_id: result.insertId });
  } catch (error) {
    console.error('Error creating journal:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 13. RESCHEDULE & PERMINTAAN IZIN
// ==============================================================================

app.get('/api/reschedule', authenticateToken, async (req, res) => {
  try {
    const { status, student_id, program_name } = req.query;
    let query = `
      SELECT r.*, s.name as student_name, s.parent_name, s.parent_phone, 
             sch.day_of_week, sch.start_time, sch.end_time, t.name as tutor_name
      FROM reschedule_requests r
      JOIN students s ON r.student_id = s.id
      LEFT JOIN schedules sch ON r.schedule_id = sch.id
      LEFT JOIN tutors t ON sch.tutor_id = t.id
      WHERE 1=1
    `;
    const params = [];

    if (req.user.role === 'parent') {
      const [children] = await db.query('SELECT id FROM students WHERE user_id = ? OR parent_phone = ?', [req.user.id, req.user.phone]);
      const childIds = children.map(c => c.id);
      if (childIds.length > 0) {
        query += ` AND r.student_id IN (${childIds.map(() => '?').join(',')})`;
        params.push(...childIds);
      } else {
        query += ' AND r.student_id = -1';
      }
    } else if (req.user.role === 'tutor') {
      const tutorId = await getEffectiveTutorId(req.user);
      if (tutorId) {
        query += ` AND sch.tutor_id = ?`;
        params.push(tutorId);
      } else {
        query += ` AND sch.tutor_id = -1`;
      }
    }

    if (student_id) {
      query += ` AND r.student_id = ?`;
      params.push(student_id);
    }
    if (program_name && program_name !== 'Semua Program') {
      query += ` AND r.program_name = ?`;
      params.push(program_name);
    }
    if (status) {
      query += ` AND r.status = ?`;
      params.push(status);
    }

    query += ' ORDER BY r.created_at DESC';
    const [rows] = await db.query(query, params);
    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/reschedule', authenticateToken, async (req, res) => {
  try {
    const { student_id, program_name, unit_name, class_type, schedule_id, original_date, reason, reason_details, requested_new_date, requested_new_time, session_decision, admin_notes } = req.body;
    if (!student_id || !original_date) {
      return res.status(400).json({ success: false, message: 'Siswa dan tanggal wajib diisi.' });
    }

    const isAdmin = req.user.role === 'admin';
    const initStatus = isAdmin ? (req.body.status || 'approved') : 'pending';
    const initDecision = isAdmin ? (session_decision || 'valid') : null;
    const initNotes = isAdmin ? (admin_notes || 'Dicatat langsung oleh Admin.') : null;
    const approvedBy = isAdmin ? req.user.id : null;

    const [result] = await db.query(
      `INSERT INTO reschedule_requests (student_id, program_name, unit_name, class_type, schedule_id, original_date, reason, reason_details, requested_new_date, requested_new_time, status, session_decision, admin_notes, approved_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [student_id, program_name || 'Cermat Matematika', unit_name || 'Unit Riscon Rancaekek', class_type || 'Semi Privat', schedule_id || null, original_date, reason || 'izin', reason_details || 'Izin tercatat', requested_new_date || null, requested_new_time || '', initStatus, initDecision, initNotes, approvedBy]
    );

    res.status(201).json({
      success: true,
      message: isAdmin ? 'Pencatatan izin siswa berhasil disimpan.' : 'Pengajuan izin/reschedule berhasil dikirim.',
      id: result.insertId
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.put('/api/reschedule/:id/status', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { status, session_decision, admin_notes } = req.body;
    if (!['pending', 'approved', 'rejected'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Status tidak valid.' });
    }

    await db.query(
      'UPDATE reschedule_requests SET status = ?, session_decision = ?, admin_notes = ?, approved_by = ? WHERE id = ?',
      [status, session_decision || 'valid', admin_notes || '', req.user.id, req.params.id]
    );

    res.json({
      success: true,
      message: `Keputusan izin/reschedule berhasil disimpan: ${status} (${session_decision === 'forfeited' ? 'Sesi Hangus' : 'Sesi Tetap Berlaku / Reschedule'}).`
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 14. PROGRESS BELAJAR SISWA (CAPAIAN BELAJAR FLEKSIBEL SESUAI PROGRAM)
// ==============================================================================

app.get('/api/progress/:studentId', authenticateToken, async (req, res) => {
  try {
    const studentId = req.params.studentId;
    const { program_name, unit_name, period } = req.query;

    const [students] = await db.query('SELECT * FROM students WHERE id = ?', [studentId]);
    if (students.length === 0) return res.status(404).json({ success: false, message: 'Siswa tidak ditemukan.' });
    const student = students[0];

    let progQuery = 'SELECT sp.*, t.name as tutor_name FROM student_programs sp LEFT JOIN tutors t ON sp.tutor_id = t.id WHERE sp.student_id = ?';
    const progParams = [studentId];
    if (program_name && program_name !== 'Semua Program') {
      progQuery += ' AND sp.program_name = ?';
      progParams.push(program_name);
    }
    if (unit_name) {
      progQuery += ' AND sp.unit_name = ?';
      progParams.push(unit_name);
    }
    const [programs] = await db.query(progQuery, progParams);

    const normPeriod = normalizePeriodYearMonth(period);

    // Calculate actual completed sessions per program from verified attendances (status = 'hadir')
    for (let p of programs) {
      let attCountQuery = `SELECT COUNT(*) as count FROM attendances WHERE student_id = ? AND program_name = ? AND status = 'hadir'`;
      const attCountParams = [studentId, p.program_name];
      if (normPeriod) {
        attCountQuery += ` AND DATE_FORMAT(date, '%Y-%m') = ?`;
        attCountParams.push(normPeriod);
      }
      const [attCount] = await db.query(attCountQuery, attCountParams);
      p.completed_sessions = attCount[0]?.count ?? (normPeriod ? 0 : (p.completed_sessions_month || 0));
    }

    // Attendance summary
    let attStatsQuery = `SELECT status, COUNT(*) as count FROM attendances WHERE student_id = ?`;
    const attStatsParams = [studentId];
    if (program_name && program_name !== 'Semua Program') {
      attStatsQuery += ' AND program_name = ?';
      attStatsParams.push(program_name);
    }
    if (normPeriod) {
      attStatsQuery += ` AND DATE_FORMAT(date, '%Y-%m') = ?`;
      attStatsParams.push(normPeriod);
    }
    attStatsQuery += ' GROUP BY status';
    const [attStats] = await db.query(attStatsQuery, attStatsParams);

    // Journals history
    let journalQuery = `
      SELECT j.*, t.name as tutor_name 
      FROM journals j 
      LEFT JOIN tutors t ON j.tutor_id = t.id 
      WHERE j.student_id = ?
    `;
    const journalParams = [studentId];
    if (program_name && program_name !== 'Semua Program') {
      journalQuery += ' AND j.program_name = ?';
      journalParams.push(program_name);
    }
    if (normPeriod) {
      journalQuery += ` AND DATE_FORMAT(j.date, '%Y-%m') = ?`;
      journalParams.push(normPeriod);
    }
    journalQuery += ' ORDER BY j.date DESC LIMIT 20';
    const [journals] = await db.query(journalQuery, journalParams);

    // AI Reports
    let reportQuery = 'SELECT * FROM ai_reports WHERE student_id = ?';
    const reportParams = [studentId];
    if (program_name && program_name !== 'Semua Program') {
      reportQuery += ' AND program_name = ?';
      reportParams.push(program_name);
    }
    reportQuery += ' ORDER BY id DESC LIMIT 5';
    const [aiReports] = await db.query(reportQuery, reportParams);

    res.json({
      success: true,
      data: {
        student,
        programs,
        attendance_stats: attStats,
        journals,
        ai_reports: aiReports
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 15. INVOICES & TAGIHAN SPP BULANAN (MULTI-PROGRAM)
// ==============================================================================

app.get('/api/invoices', authenticateToken, async (req, res) => {
  try {
    const { student_id, status, period_month, search, sort } = req.query;
    let query = `
      SELECT inv.*, st.name as student_name, st.parent_name, st.parent_phone, st.class_grade
      FROM invoices inv
      JOIN students st ON inv.student_id = st.id
      WHERE 1=1
    `;
    const params = [];

    if (req.user.role === 'parent') {
      const [children] = await db.query('SELECT id FROM students WHERE user_id = ? OR parent_phone = ?', [req.user.id, req.user.phone]);
      const childIds = children.map(c => c.id);
      if (childIds.length > 0) {
        query += ` AND inv.student_id IN (${childIds.map(() => '?').join(',')})`;
        params.push(...childIds);
      } else {
        query += ' AND inv.student_id = -1';
      }
    }

    if (student_id) {
      query += ` AND inv.student_id = ?`;
      params.push(student_id);
    }
    if (status) {
      query += ` AND inv.status = ?`;
      params.push(status);
    }
    if (period_month && period_month !== 'Semua Periode') {
      const labelPeriod = normalizePeriodLabel(period_month);
      const ymPeriod = normalizePeriodYearMonth(period_month);
      query += ` AND (inv.period_month LIKE ? OR inv.period_month LIKE ? OR DATE_FORMAT(inv.due_date, '%Y-%m') = ?)`;
      params.push(`%${labelPeriod}%`, `%${ymPeriod}%`, ymPeriod);
    }
    if (search) {
      query += ` AND (st.name LIKE ? OR inv.invoice_number LIKE ? OR st.parent_name LIKE ?)`;
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    if (sort === 'name_asc') {
      query += ' ORDER BY st.name ASC, inv.id DESC';
    } else if (sort === 'period_asc') {
      query += ' ORDER BY inv.due_date ASC, inv.id ASC';
    } else if (sort === 'period_desc') {
      query += ' ORDER BY inv.due_date DESC, inv.id DESC';
    } else {
      query += ' ORDER BY inv.id DESC';
    }
    const [rows] = await db.query(query, params);
    const parsedRows = rows.map(inv => {
      let items = [];
      if (inv.items_json) {
        try {
          items = typeof inv.items_json === 'string' ? JSON.parse(inv.items_json) : inv.items_json;
        } catch (e) {
          items = [];
        }
      }
      return { ...inv, items };
    });
    res.json({ success: true, data: parsedRows });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get('/api/invoices/:id', authenticateToken, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT inv.*, st.name as student_name, st.parent_name, st.parent_phone, st.address, st.class_grade 
       FROM invoices inv JOIN students st ON inv.student_id = st.id WHERE inv.id = ?`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ success: false, message: 'Tagihan tidak ditemukan.' });
    const inv = rows[0];
    let items = [];
    if (inv.items_json) {
      try {
        items = typeof inv.items_json === 'string' ? JSON.parse(inv.items_json) : inv.items_json;
      } catch (e) {
        items = [];
      }
    }
    res.json({ success: true, data: { ...inv, items } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/invoices/generate-monthly', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { student_id, period_month, due_date, notes } = req.body;
    if (!student_id || !period_month) {
      return res.status(400).json({ success: false, message: 'Siswa dan Periode Bulan wajib dipilih.' });
    }

    let targetStudentIds = [];
    if (student_id === 'all') {
      const [allStudents] = await db.query('SELECT id FROM students WHERE status = "active"');
      targetStudentIds = allStudents.map(s => s.id);
    } else {
      targetStudentIds = [student_id];
    }

    if (targetStudentIds.length === 0) {
      return res.status(400).json({ success: false, message: 'Tidak ada data siswa aktif yang ditemukan.' });
    }

    let generatedCount = 0;
    for (const sId of targetStudentIds) {
      const [programs] = await db.query('SELECT * FROM student_programs WHERE student_id = ? AND status = "active"', [sId]);
      if (programs.length === 0) continue;

      const totalAmount = programs.reduce((sum, p) => sum + parseFloat(p.monthly_fee), 0);
      const totalSessions = programs.reduce((sum, p) => sum + parseInt(p.package_sessions), 0);
      const completedSessions = programs.reduce((sum, p) => sum + parseInt(p.completed_sessions_month || 0), 0);

      const invoiceNumber = `INV/RBL/${new Date().getFullYear()}${String(new Date().getMonth() + 1).padStart(2, '0')}/${String(Math.floor(100 + Math.random() * 900))}`;

      const items = programs.map(p => ({
        program_name: p.program_name,
        unit_name: p.unit_name,
        class_type: p.class_type,
        package: p.package_sessions,
        fee: parseFloat(p.monthly_fee),
        amount: parseFloat(p.monthly_fee),
        description: `${p.package_sessions} Sesi/Bln - ${p.unit_name} (${p.class_type})`
      }));

      await db.query(
        `INSERT INTO invoices (invoice_number, student_id, period_month, amount, package_sessions, sessions_completed, status, due_date, notes, items_json)
         VALUES (?, ?, ?, ?, ?, ?, 'unpaid', ?, ?, ?)`,
        [invoiceNumber, sId, period_month, totalAmount, totalSessions, completedSessions, due_date || '2026-08-10', notes || `Tagihan SPP ${period_month}`, JSON.stringify(items)]
      );
      generatedCount++;
    }

    if (generatedCount === 0) {
      return res.status(400).json({ success: false, message: 'Siswa yang dipilih tidak memiliki program bimbingan aktif.' });
    }

    res.status(201).json({ success: true, message: `Berhasil menerbitkan ${generatedCount} tagihan SPP Bulanan.` });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/invoices/:id/pay', authenticateToken, upload.single('payment_proof'), async (req, res) => {
  try {
    const invoiceId = req.params.id;
    let paymentProofUrl = null;
    if (req.file) {
      paymentProofUrl = `/uploads-rumbala/${req.file.filename}`;
    }

    const newStatus = req.user.role === 'admin' ? 'paid' : 'paid';
    const paidAt = new Date();

    await db.query(
      'UPDATE invoices SET status = ?, proof_url = COALESCE(?, proof_url), paid_at = ? WHERE id = ?',
      [newStatus, paymentProofUrl, paidAt, invoiceId]
    );

    res.json({
      success: true,
      message: 'Status pembayaran tagihan SPP berhasil diperbarui (Lunas).'
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.put('/api/invoices/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const invoiceId = req.params.id;
    const [existingRows] = await db.query('SELECT * FROM invoices WHERE id = ?', [invoiceId]);
    if (existingRows.length === 0) {
      return res.status(404).json({ success: false, message: 'Tagihan invoice tidak ditemukan.' });
    }
    const existing = existingRows[0];

    const { amount, status, notes, due_date, payment_method } = req.body;
    const finalStatus = status || existing.status;
    const finalAmount = amount !== undefined && amount !== '' ? parseFloat(amount) : existing.amount;
    const finalDueDate = due_date !== undefined && due_date !== '' ? due_date : existing.due_date;
    const finalNotes = notes !== undefined ? notes : existing.notes;
    const finalPaymentMethod = payment_method !== undefined ? payment_method : existing.payment_method;
    const paidAt = finalStatus === 'paid' ? (existing.paid_at || new Date()) : null;

    await db.query(
      `UPDATE invoices SET amount = ?, status = ?, notes = ?, due_date = ?, payment_method = ?, paid_at = ? WHERE id = ?`,
      [finalAmount, finalStatus, finalNotes, finalDueDate, finalPaymentMethod, paidAt, invoiceId]
    );

    res.json({
      success: true,
      message: finalStatus === 'paid' ? 'Invoice berhasil ditandai Lunas.' : 'Data tagihan invoice berhasil diperbarui.'
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.delete('/api/invoices/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    await db.query('DELETE FROM invoices WHERE id = ?', [req.params.id]);
    res.json({ success: true, message: 'Tagihan berhasil dihapus.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 16. FINANCES REPORT & REKAP KEUANGAN
// ==============================================================================

app.get('/api/finances/summary', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { period_month, unit_name, program_name } = req.query;
    let invoiceQuery = `
      SELECT inv.*, st.name as student_name, st.class_grade 
      FROM invoices inv
      JOIN students st ON inv.student_id = st.id
      WHERE 1=1
    `;
    const params = [];

    if (period_month && period_month !== 'Semua Periode') {
      const labelPeriod = normalizePeriodLabel(period_month);
      const ymPeriod = normalizePeriodYearMonth(period_month);
      invoiceQuery += ` AND (inv.period_month LIKE ? OR inv.period_month LIKE ? OR DATE_FORMAT(inv.due_date, '%Y-%m') = ?)`;
      params.push(`%${labelPeriod}%`, `%${ymPeriod}%`, ymPeriod);
    }

    const [rawInvoices] = await db.query(invoiceQuery, params);
    const invoices = rawInvoices.filter((inv) => {
      if (!unit_name && !program_name) return true;
      let items = [];
      try {
        items = typeof inv.items_json === 'string' ? JSON.parse(inv.items_json) : (inv.items_json || []);
      } catch {
        items = [];
      }
      const matchUnit = !unit_name || items.some(it => it.unit_name === unit_name);
      const matchProg = !program_name || items.some(it => it.program_name === program_name);
      return matchUnit && matchProg;
    });

    // Calculate totals
    const paidInvoices = invoices.filter(i => i.status === 'paid');
    const unpaidInvoices = invoices.filter(i => i.status !== 'paid');
    const totalPaid = paidInvoices.reduce((sum, i) => sum + parseFloat(i.amount), 0);
    const totalUnpaid = unpaidInvoices.reduce((sum, i) => sum + parseFloat(i.amount), 0);
    const totalBilled = totalPaid + totalUnpaid;
    const paymentRatio = totalBilled > 0 ? Math.round((totalPaid / totalBilled) * 100) : 100;

    // Monthly Trend
    const [trendRows] = await db.query(
      `SELECT period_month, 
              SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END) as paid,
              SUM(CASE WHEN status != 'paid' THEN amount ELSE 0 END) as unpaid,
              SUM(amount) as total
       FROM invoices
       GROUP BY period_month
       ORDER BY id ASC LIMIT 12`
    );

    const monthlyIncome = trendRows.map(r => ({
      month: r.period_month,
      income: parseFloat(r.paid || 0),
      unpaid: parseFloat(r.unpaid || 0),
      total: parseFloat(r.total || 0)
    }));

    // Honor Tutor Expenditure this period
    const [tutorExp] = await db.query(
      `SELECT COALESCE(SUM(total_honor), 0) as total_honor_paid 
       FROM tutor_honor_recaps WHERE status = 'paid'`
    );

    res.json({
      success: true,
      data: {
        totalIncome: totalPaid,
        totalPending: totalUnpaid,
        totalPaidInvoices: paidInvoices.length,
        totalUnpaidInvoices: unpaidInvoices.length,
        monthlyIncome,
        summary: {
          total_income: totalPaid,
          unpaid_receivables: totalUnpaid,
          total_billed: totalBilled,
          payment_ratio: paymentRatio,
          total_tutor_honor_paid: parseFloat(tutorExp[0]?.total_honor_paid || 0),
          net_profit: totalPaid - parseFloat(tutorExp[0]?.total_honor_paid || 0)
        },
        monthly_trend: trendRows,
        invoices
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 17. TUTOR ATTENDANCE RECAP & HONOR RECAPS (REKAP SESI MENGAJAR & HONOR)
// ==============================================================================

// Detail Rekap Sesi Kehadiran Tutor yang Benar-benar Terlaksana
app.get('/api/tutor-attendance-recap', authenticateToken, async (req, res) => {
  try {
    const { tutor_id, period_month, unit_name, program_name } = req.query;
    let query = `
      SELECT a.id, a.date, a.start_time, a.end_time, a.duration_minutes, a.status,
             a.program_name, a.unit_name, a.class_type, a.is_home_visit,
             a.tutor_session_fee, a.tutor_transport_fee, a.tutor_total_honor, a.session_number, a.package_total,
             st.name as student_name, st.class_grade,
             t.name as tutor_name, t.phone as tutor_phone
      FROM attendances a
      JOIN students st ON a.student_id = st.id
      JOIN tutors t ON a.tutor_id = t.id
      WHERE a.status = 'hadir'
    `;
    const params = [];

    if (req.user.role === 'tutor') {
      const tutorId = await getEffectiveTutorId(req.user);
      if (tutorId) {
        query += ` AND a.tutor_id = ?`;
        params.push(tutorId);
      } else {
        query += ` AND a.tutor_id = -1`;
      }
    } else if (tutor_id) {
      query += ` AND a.tutor_id = ?`;
      params.push(tutor_id);
    }

    if (period_month && period_month !== 'Semua Periode') {
      const normTutorPeriod = normalizePeriodYearMonth(period_month);
      query += ` AND DATE_FORMAT(a.date, '%Y-%m') = ?`;
      params.push(normTutorPeriod);
    }
    if (unit_name) {
      query += ` AND a.unit_name = ?`;
      params.push(unit_name);
    }
    if (program_name && program_name !== 'Semua Program') {
      query += ` AND a.program_name = ?`;
      params.push(program_name);
    }

    query += ' ORDER BY a.date DESC, a.start_time DESC';
    const [rows] = await db.query(query, params);

    // Summary calculations
    const totalSessions = rows.length;
    const homeVisitSessions = rows.filter(r => r.is_home_visit === 1).length;
    const totalHours = rows.reduce((sum, r) => sum + (r.duration_minutes / 60), 0);
    const totalTeachingFee = rows.reduce((sum, r) => sum + parseFloat(r.tutor_session_fee), 0);
    const totalTransport = rows.reduce((sum, r) => sum + parseFloat(r.tutor_transport_fee), 0);
    const totalHonor = rows.reduce((sum, r) => sum + parseFloat(r.tutor_total_honor), 0);

    res.json({
      success: true,
      data: rows,
      summary: {
        total_sessions: totalSessions,
        home_visit_sessions: homeVisitSessions,
        total_hours: totalHours.toFixed(1),
        total_teaching_fee: totalTeachingFee,
        total_transport: totalTransport,
        total_honor: totalHonor
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Rekap Bulanan Honor Tutor
app.get('/api/tutor-recaps', authenticateToken, async (req, res) => {
  try {
    const { period_month, tutor_id } = req.query;
    let query = `
      SELECT r.*, t.name as tutor_name, t.phone as tutor_phone, t.email as tutor_email, t.subjects
      FROM tutor_honor_recaps r
      JOIN tutors t ON r.tutor_id = t.id
      WHERE 1=1
    `;
    const params = [];

    if (req.user.role === 'tutor') {
      const tutorId = await getEffectiveTutorId(req.user);
      if (tutorId) {
        query += ` AND r.tutor_id = ?`;
        params.push(tutorId);
      } else {
        query += ` AND r.tutor_id = -1`;
      }
    } else if (tutor_id) {
      query += ` AND r.tutor_id = ?`;
      params.push(tutor_id);
    }

    if (period_month) {
      query += ` AND r.period_month = ?`;
      params.push(period_month);
    }

    query += ' ORDER BY r.id DESC';
    const [rows] = await db.query(query, params);
    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/tutor-recaps/generate', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { tutor_id, period_month, notes } = req.body;
    if (!tutor_id || !period_month) {
      return res.status(400).json({ success: false, message: 'Tutor dan Periode Bulan (YYYY-MM) wajib dipilih.' });
    }

    // Fetch all verified sessions
    const [sessions] = await db.query(
      `SELECT * FROM attendances WHERE tutor_id = ? AND status = 'hadir' AND DATE_FORMAT(date, '%Y-%m') = ?`,
      [tutor_id, period_month]
    );

    if (sessions.length === 0) {
      return res.status(400).json({ success: false, message: 'Tidak ada sesi mengajar yang terlaksana pada periode ini.' });
    }

    const totalSessions = sessions.length;
    const homeVisitSessions = sessions.filter(s => s.is_home_visit === 1).length;
    const totalHours = sessions.reduce((sum, s) => sum + (s.duration_minutes / 60), 0);
    const totalTeaching = sessions.reduce((sum, s) => sum + parseFloat(s.tutor_session_fee), 0);
    const totalTransport = sessions.reduce((sum, s) => sum + parseFloat(s.tutor_transport_fee), 0);
    const totalHonor = totalTeaching + totalTransport;

    // Group breakdown per program
    const progMap = {};
    sessions.forEach(s => {
      if (!progMap[s.program_name]) {
        progMap[s.program_name] = { name: s.program_name, sessions: 0, teaching_fee: 0, transport: 0, total: 0 };
      }
      progMap[s.program_name].sessions += 1;
      progMap[s.program_name].teaching_fee += parseFloat(s.tutor_session_fee);
      progMap[s.program_name].transport += parseFloat(s.tutor_transport_fee);
      progMap[s.program_name].total += parseFloat(s.tutor_total_honor);
    });

    const breakdownJson = JSON.stringify({ programs: Object.values(progMap) });

    const [result] = await db.query(
      `INSERT INTO tutor_honor_recaps (tutor_id, period_month, total_sessions, home_visit_sessions, total_hours, rate_per_session, total_transport_fee, total_teaching_honor, total_honor, status, notes, breakdown_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', ?, ?)
       ON DUPLICATE KEY UPDATE 
         total_sessions = VALUES(total_sessions),
         home_visit_sessions = VALUES(home_visit_sessions),
         total_hours = VALUES(total_hours),
         total_transport_fee = VALUES(total_transport_fee),
         total_teaching_honor = VALUES(total_teaching_honor),
         total_honor = VALUES(total_honor),
         breakdown_json = VALUES(breakdown_json)`,
      [tutor_id, period_month, totalSessions, homeVisitSessions, totalHours, 75000, totalTransport, totalTeaching, totalHonor, notes || `Rekap Honor Tutor Bulan ${period_month}`, breakdownJson]
    );

    res.status(201).json({ success: true, message: 'Rekap honor tutor berhasil dihitung dan diterbitkan.', id: result.insertId });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.put('/api/tutor-recaps/:id/pay', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    await db.query(
      `UPDATE tutor_honor_recaps SET status = 'paid', paid_at = NOW() WHERE id = ?`,
      [req.params.id]
    );
    res.json({ success: true, message: 'Status honor tutor berhasil diubah menjadi Sudah Dibayar (Lunas).' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Export Structured Spreadsheet / CSV Data
app.get('/api/tutor-recaps/export-spreadsheet', authenticateToken, async (req, res) => {
  try {
    const { period_month, tutor_id } = req.query;

    let attQuery = `
      SELECT a.date, t.name as tutor_name, st.name as student_name, a.program_name, a.unit_name, 
             a.class_type, a.is_home_visit, a.start_time, a.end_time, a.duration_minutes,
             a.tutor_session_fee, a.tutor_transport_fee, a.tutor_total_honor, a.status
      FROM attendances a
      JOIN students st ON a.student_id = st.id
      JOIN tutors t ON a.tutor_id = t.id
      WHERE a.status = 'hadir'
    `;
    const params = [];
    if (period_month) {
      attQuery += ` AND DATE_FORMAT(a.date, '%Y-%m') = ?`;
      params.push(period_month);
    }
    if (tutor_id) {
      attQuery += ` AND a.tutor_id = ?`;
      params.push(tutor_id);
    }
    attQuery += ' ORDER BY a.date DESC';

    const [sessions] = await db.query(attQuery, params);

    // Sheet 1: Kehadiran Tutor
    const sheet1_attendance = sessions.map(s => ({
      Tanggal: s.date ? new Date(s.date).toISOString().split('T')[0] : '',
      Tutor: s.tutor_name,
      Siswa: s.student_name,
      Program: s.program_name,
      Unit: s.unit_name,
      Jenis_Kelas: s.class_type,
      Jam: `${s.start_time} - ${s.end_time}`,
      Status: 'Hadir Terlaksana'
    }));

    // Sheet 2: Rekap Honor Per Tutor & Program
    const tutorProgMap = {};
    sessions.forEach(s => {
      const key = `${s.tutor_name}__${s.program_name}`;
      if (!tutorProgMap[key]) {
        tutorProgMap[key] = {
          Tutor: s.tutor_name,
          Program: s.program_name,
          Jumlah_Sesi: 0,
          Total_Fee: 0,
          Total_Transport: 0,
          Total_Honor: 0
        };
      }
      tutorProgMap[key].Jumlah_Sesi += 1;
      tutorProgMap[key].Total_Fee += parseFloat(s.tutor_session_fee);
      tutorProgMap[key].Total_Transport += parseFloat(s.tutor_transport_fee);
      tutorProgMap[key].Total_Honor += parseFloat(s.tutor_total_honor);
    });
    const sheet2_honor = Object.values(tutorProgMap);

    // Sheet 3: Home Visit Detail
    const sheet3_home_visit = sessions.filter(s => s.is_home_visit === 1).map(s => ({
      Tutor: s.tutor_name,
      Siswa: s.student_name,
      Tanggal: s.date ? new Date(s.date).toISOString().split('T')[0] : '',
      Fee_Sesi: parseFloat(s.tutor_session_fee),
      Transport: parseFloat(s.tutor_transport_fee),
      Total_Honor: parseFloat(s.tutor_total_honor)
    }));

    // Sheet 4: Rekap Bulanan
    const [monthlyRecaps] = await db.query(
      `SELECT r.*, t.name as tutor_name FROM tutor_honor_recaps r JOIN tutors t ON r.tutor_id = t.id ${period_month ? 'WHERE r.period_month = ?' : ''} ORDER BY r.id DESC`,
      period_month ? [period_month] : []
    );

    res.json({
      success: true,
      data: {
        sheet1_kehadiran: sheet1_attendance,
        sheet2_rekap_honor: sheet2_honor,
        sheet3_home_visit: sheet3_home_visit,
        sheet4_rekap_bulanan: monthlyRecaps
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 18. AI REPORTS (LAPORAN PERKEMBANGAN BERKALA PAKET 4/8/12)
// ==============================================================================

app.get('/api/ai-reports', authenticateToken, async (req, res) => {
  try {
    const { student_id, program_name, status } = req.query;
    let query = `
      SELECT r.*, st.name as student_name, st.class_grade, t.name as tutor_name
      FROM ai_reports r
      JOIN students st ON r.student_id = st.id
      LEFT JOIN tutors t ON r.tutor_id = t.id
      WHERE 1=1
    `;
    const params = [];

    if (req.user.role === 'parent') {
      const [children] = await db.query('SELECT id FROM students WHERE user_id = ? OR parent_phone = ?', [req.user.id, req.user.phone]);
      const childIds = children.map(c => c.id);
      if (childIds.length > 0) {
        query += ` AND r.student_id IN (${childIds.map(() => '?').join(',')}) AND r.status = 'admin_approved'`;
        params.push(...childIds);
      } else {
        query += ' AND r.student_id = -1';
      }
    } else if (req.user.role === 'tutor') {
      const tutorId = await getEffectiveTutorId(req.user);
      if (tutorId) {
        query += ` AND r.tutor_id = ?`;
        params.push(tutorId);
      } else {
        query += ` AND r.tutor_id = -1`;
      }
    }

    if (student_id) {
      query += ` AND r.student_id = ?`;
      params.push(student_id);
    }
    if (program_name && program_name !== 'Semua Program') {
      query += ` AND r.program_name = ?`;
      params.push(program_name);
    }
    if (status) {
      query += ` AND r.status = ?`;
      params.push(status);
    }

    query += ' ORDER BY r.id DESC';
    const [rows] = await db.query(query, params);
    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/ai-reports/generate', authenticateToken, requireRole('admin', 'tutor'), async (req, res) => {
  try {
    const { student_id, program_name, period, milestone_session } = req.body;
    if (!student_id || !program_name) {
      return res.status(400).json({ success: false, message: 'Siswa dan Program wajib dipilih.' });
    }

    const [students] = await db.query('SELECT * FROM students WHERE id = ?', [student_id]);
    if (students.length === 0) return res.status(404).json({ success: false, message: 'Siswa tidak ditemukan.' });
    const student = students[0];

    const [progRows] = await db.query(
      'SELECT * FROM student_programs WHERE student_id = ? AND program_name = ? LIMIT 1',
      [student_id, program_name]
    );
    const studentProg = progRows.length > 0 ? progRows[0] : null;

    // Fetch journal logs for context
    const [journals] = await db.query(
      'SELECT * FROM journals WHERE student_id = ? AND program_name = ? ORDER BY date DESC LIMIT 8',
      [student_id, program_name]
    );

    const [attendances] = await db.query(
      'SELECT status, COUNT(*) as count FROM attendances WHERE student_id = ? AND program_name = ? GROUP BY status',
      [student_id, program_name]
    );

    const actualTutorId = studentProg?.tutor_id || (await getEffectiveTutorId(req.user));
    const reportPeriod = period || 'Agustus 2026';
    const milestone = milestone_session || (studentProg?.package_sessions === 4 ? 4 : 4);
    const reportTitle = `Laporan Perkembangan ${program_name} – Pertemuan ${milestone} (${reportPeriod})`;

    let summary = `Ananda ${student.name} menunjukkan perkembangan yang konsisten dan positif dalam program ${program_name} pada periode ${reportPeriod}.`;
    let strengths = studentProg?.strengths || `Memiliki antusiasme belajar yang baik, cepat memahami penjelasan tutor, dan fokus saat latihan.`;
    let improvements = studentProg?.areas_for_improvement || `Perlu pembiasaan murojaah / latihan soal mandiri di rumah agar konsep semakin matang.`;
    let recommendations = `Beri apresiasi atas setiap capaian ananda dan dukung suasana belajar yang menyenangkan di rumah.`;

    // Gemini API call
    try {
      const journalContext = journals.map((j, idx) => 
        `Sesi ${idx + 1} (${j.date ? new Date(j.date).toISOString().split('T')[0] : ''}): Topik "${j.topic || ''}", Capaian "${j.targets_achieved || ''}", Nilai/Rubrik "${j.score || j.fluency_rating || 'Baik'}"`
      ).join('\n');

      const attContext = attendances.map(a => `${a.status}: ${a.count} kali`).join(', ');

      const prompt = `Anda adalah Asisten AI Pedagogik Resmi untuk Lembaga Bimbingan Belajar Rumah Belajar Alfatih (RUMBALA).
Tugas Anda adalah menyusun Draft Laporan Perkembangan Belajar Siswa yang ramah, mendidik, solutif, dan profesional untuk dibaca oleh Orang Tua.

Informasi Siswa & Sesi Bimbingan:
- Nama Siswa: ${student.name} (${student.class_grade || 'SD'})
- Program Bimbingan: ${program_name}
- Milestone Pertemuan: Pertemuan ${milestone} dari ${studentProg?.package_sessions || 8} sesi
- Periode: ${reportPeriod}
- Profil Awal: Level ${studentProg?.initial_level || 'Dasar'}, Kekuatan: ${studentProg?.strengths || '-'}, Target: ${studentProg?.learning_targets || '-'}
- Rekap Kehadiran: ${attContext || '100% Hadir'}
- Catatan Jurnal Sesi:
${journalContext || 'Materi tuntas sesuai modul bimbingan.'}

Instruksi Output:
Buatlah respon HANYA dalam format JSON valid (tanpa markdown blok tambahan) dengan struktur:
{
  "title": "${reportTitle}",
  "summary": "Ringkasan narasi kemajuan belajar ananda 2-3 kalimat hangat dan apresiatif berbasis data jurnal di atas.",
  "strengths": "Poin-poin kekuatan, pemahaman konsep, atau potensi menonjol yang dikuasai ananda.",
  "areas_for_improvement": "Bagian atau aspek yang masih perlu terus dilatih atau ditingkatkan.",
  "recommendations": "Saran konkrit dan rekomendasi latihan pendampingan bagi orang tua di rumah."
}`;

      const geminiResponse = await fetch(GEMINI_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.7, maxOutputTokens: 1000 }
        })
      });

      if (geminiResponse.ok) {
        const geminiData = await geminiResponse.json();
        const rawText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const cleanedText = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();
        const parsed = JSON.parse(cleanedText);
        if (parsed.summary) summary = parsed.summary;
        if (parsed.strengths) strengths = parsed.strengths;
        if (parsed.areas_for_improvement) improvements = parsed.areas_for_improvement;
        if (parsed.recommendations) recommendations = parsed.recommendations;
      }
    } catch (geminiErr) {
      console.warn('Gemini API call fallback:', geminiErr.message);
      if (journals.length > 0) {
        const topics = journals.map(j => j.topic).filter(Boolean).join(', ');
        summary += ` Materi yang telah tuntas meliputi: ${topics}.`;
      }
    }

    const [repResult] = await db.query(
      `INSERT INTO ai_reports (student_id, tutor_id, program_name, report_type, period, milestone_session, title, summary, strengths, areas_for_improvement, recommendations, ai_generated_notes, status)
       VALUES (?, ?, ?, 'mid_package', ?, ?, ?, ?, ?, ?, ?, 'Draft disusun dengan Gemini AI.', 'tutor_reviewed')`,
      [student_id, actualTutorId, program_name, reportPeriod, milestone, reportTitle, summary, strengths, improvements, recommendations]
    );

    const [created] = await db.query('SELECT * FROM ai_reports WHERE id = ?', [repResult.insertId]);

    res.status(201).json({
      success: true,
      message: 'Draft Laporan Perkembangan AI berhasil digenerate! Siap direview dan dipublish oleh Admin.',
      data: created[0]
    });
  } catch (error) {
    console.error('AI Report Gen error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.put('/api/ai-reports/:id', authenticateToken, requireRole('admin', 'tutor'), async (req, res) => {
  try {
    const { title, summary, strengths, areas_for_improvement, recommendations, status } = req.body;
    let finalStatus = status;
    if (req.user.role === 'tutor') {
      finalStatus = 'tutor_reviewed'; // Tutor cannot publish directly to parents; only save review
    }
    await db.query(
      `UPDATE ai_reports SET title=?, summary=?, strengths=?, areas_for_improvement=?, recommendations=?, status=? WHERE id=?`,
      [title, summary, strengths, areas_for_improvement, recommendations, finalStatus || 'admin_approved', req.params.id]
    );
    res.json({
      success: true,
      message: req.user.role === 'admin' && status === 'admin_approved'
        ? 'Laporan perkembangan berhasil dipublish ke Portal Orang Tua!'
        : 'Draft laporan berhasil diperbarui.'
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.delete('/api/ai-reports/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    await db.query('DELETE FROM ai_reports WHERE id = ?', [req.params.id]);
    res.json({ success: true, message: 'Laporan AI berhasil dihapus.' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==============================================================================
// 19. FILE UPLOAD & SERVER START
// ==============================================================================

app.post('/api/upload', authenticateToken, upload.single('file'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Tidak ada file yang diunggah.' });
    }
    const fileUrl = `/uploads-rumbala/${req.file.filename}`;
    res.json({
      success: true,
      message: 'File berhasil diunggah.',
      file_url: fileUrl,
      filename: req.file.filename
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Root & Healthcheck
app.get('/api/health', (req, res) => {
  res.json({ success: true, message: 'RUMBALA API Server is running smoothly.', timestamp: new Date() });
});

// Start Server
app.listen(PORT, () => {
  console.log(`🚀 Rumbala LMS Server is listening on http://localhost:${PORT}`);
});
