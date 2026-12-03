const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(__dirname));

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

const ORDERS_FILE = path.join(__dirname, 'orders-data.json');
const SALES_FILE = path.join(__dirname, 'sales-history.json');

function readJsonArray(filePath) {
  try {
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, JSON.stringify([], null, 2));
      return [];
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

function writeJsonArray(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
}

function readOrders() {
  return readJsonArray(ORDERS_FILE);
}

function writeOrders(orders) {
  writeJsonArray(ORDERS_FILE, orders);
}

function readSales() {
  return readJsonArray(SALES_FILE);
}

function writeSales(sales) {
  writeJsonArray(SALES_FILE, sales);
}

async function sendCashOrderEmail(order) {
  const recipient = String(order.customerEmail || '').trim();
  if (!recipient || recipient === '-' || !recipient.includes('@')) {
    return { sent: false, reason: 'Email pelanggan tidak valid' };
  }

  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const fromEmail = (process.env.MAIL_FROM || 'onboarding@resend.dev').trim();
  const fromName = (process.env.MAIL_FROM_NAME || 'Q-MATE').trim();

  if (!apiKey) {
    return { sent: false, reason: 'RESEND_API_KEY belum diatur di Railway' };
  }

  const itemsRows = (order.items || [])
    .map((it) => `
      <tr>
        <td style="padding:8px; border-bottom:1px solid #e2e8f0;">${it.nama}</td>
        <td style="padding:8px; border-bottom:1px solid #e2e8f0; text-align:center;">x${it.qty}</td>
        <td style="padding:8px; border-bottom:1px solid #e2e8f0; text-align:right;">Rp ${(Number(it.harga) * Number(it.qty)).toLocaleString('id-ID')}</td>
      </tr>
    `)
    .join('');

  const htmlBody = `
    <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px;">
      <h2 style="margin:0 0 6px; color:#A25A34;">Q-MATE — Pembayaran Tunai Diterima</h2>
      <p style="margin:0 0 14px; color:#64748b; font-size:14px;">Terima kasih, <b>${order.customerName}</b>! Pembayaran tunai kamu sudah dikonfirmasi kasir dan pesanan sedang diproses.</p>
      <div style="background:#f8fafc; padding:12px; border-radius:8px; margin-bottom:14px; font-size:13px;">
        <div><b>Nomor Antrean:</b> #${order.queueNumber}</div>
        <div><b>ID Pesanan:</b> ${order.orderId}</div>
        <div><b>Metode Bayar:</b> TUNAI (Cash)</div>
        <div><b>Waktu:</b> ${order.date} • Jam ${order.time}</div>
      </div>
      <table style="width:100%; border-collapse:collapse; font-size:14px; margin-bottom:14px;">
        <thead>
          <tr style="background:#fef3c7; text-align:left;">
            <th style="padding:8px;">Menu</th>
            <th style="padding:8px; text-align:center;">Qty</th>
            <th style="padding:8px; text-align:right;">Subtotal</th>
          </tr>
        </thead>
        <tbody>${itemsRows}</tbody>
      </table>
      <div style="font-size:16px; font-weight:bold; text-align:right; color:#B45309;">
        Total Dibayar: Rp ${Number(order.totalAmount || 0).toLocaleString('id-ID')}
      </div>
    </div>
  `;

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: `${fromName} <${fromEmail}>`,
      to: [recipient],
      subject: `Struk Pesanan Tunai #${order.queueNumber} (${order.orderId}) - Q-MATE`,
      html: htmlBody
    })
  });

  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    return { sent: false, reason: result.message || `HTTP ${response.status}` };
  }

  return { sent: true, id: result.id };
}

// Verifikasi Login Email & Password Admin
app.post('/api/admin/login', (req, res) => {
  const { email, password } = req.body || {};
  const validEmail = (process.env.ADMIN_EMAIL || 'zibrizabasit16@gmail.com').trim().toLowerCase();
  const validPassword = process.env.ADMIN_PASSWORD || 'QmateAdmin2026';

  if (!email || !password) {
    return res.status(400).json({ success: false, message: 'Email dan password wajib diisi' });
  }

  if (String(email).trim().toLowerCase() !== validEmail || String(password) !== validPassword) {
    return res.status(401).json({ success: false, message: 'Email atau password admin salah' });
  }

  return res.json({
    success: true,
    admin: { email: validEmail }
  });
});

// Transaksi Midtrans Snap (Khusus QRIS)
app.post('/api/transactions', async (req, res) => {
  try {
    const { customerName, customerEmail, totalAmount, booth, items } = req.body || {};
    const serverKey = process.env.MIDTRANS_SERVER_KEY;

    if (!serverKey) {
      return res.status(500).json({
        success: false,
        message: 'MIDTRANS_SERVER_KEY belum diatur di Railway'
      });
    }

    const grossAmount = Math.round(Number(totalAmount) || 0);
    if (grossAmount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Total pembayaran tidak valid'
      });
    }

    const orderId = 'QMATE-' + Date.now() + '-' + Math.floor(100 + Math.random() * 900);
    const isProduction = !serverKey.startsWith('SB-');
    const snapUrl = isProduction
      ? 'https://app.midtrans.com/snap/v1/transactions'
      : 'https://app.sandbox.midtrans.com/snap/v1/transactions';

    const authHeader = 'Basic ' + Buffer.from(serverKey + ':').toString('base64');

    const itemDetails = Array.isArray(items) && items.length > 0
      ? items.map((it, idx) => ({
          id: 'ITEM-' + (idx + 1),
          price: Math.round(Number(it.price) || 0),
          quantity: Math.max(1, Math.round(Number(it.qty) || 1)),
          name: String(it.name || 'Menu Q-MATE').slice(0, 50)
        }))
      : [{
          id: 'ITEM-1',
          price: grossAmount,
          quantity: 1,
          name: 'Pesanan Q-MATE'
        }];

    const payload = {
      transaction_details: {
        order_id: orderId,
        gross_amount: grossAmount
      },
      customer_details: {
        first_name: String(customerName || 'Pelanggan Q-MATE').slice(0, 50),
        email: String(customerEmail || 'pelanggan@qmate.com')
      },
      item_details: itemDetails,
      custom_field1: booth || 'B-04'
    };

    const midtransRes = await fetch(snapUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Authorization': authHeader
      },
      body: JSON.stringify(payload)
    });

    const midtransData = await midtransRes.json().catch(() => ({}));

    if (!midtransRes.ok || !midtransData.token) {
      return res.status(midtransRes.status || 400).json({
        success: false,
        message: (midtransData.error_messages && midtransData.error_messages[0]) || midtransData.message || 'Gagal membuat transaksi Midtrans'
      });
    }

    return res.json({
      success: true,
      data: {
        orderId,
        snapToken: midtransData.token,
        redirectUrl: midtransData.redirect_url || null
      }
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: err.message || 'Terjadi kesalahan pada server transaksi'
    });
  }
});

// Ambil antrean aktif
app.get('/api/orders', (req, res) => {
  const orders = readOrders();
  res.json({ success: true, data: orders });
});

// Ambil seluruh arsip penjualan & omset
app.get('/api/sales', (req, res) => {
  const sales = readSales();
  res.json({ success: true, data: sales });
});

// Simpan pesanan baru (QRIS langsung masuk omset, Tunai tunggu konfirmasi kasir)
app.post('/api/orders', (req, res) => {
  const incoming = req.body || {};
  if (!incoming.orderId) {
    return res.status(400).json({ success: false, message: 'orderId wajib diisi' });
  }

  const orders = readOrders();
  const sales = readSales();
  const exists = orders.find((o) => o.orderId === incoming.orderId);

  if (!exists) {
    const now = new Date();
    const maxExistingQueue = [...orders, ...sales].reduce((maxVal, item) => {
      const parsed = parseInt(String(item.queueNumber || '0').replace(/\D/g, ''), 10);
      return !Number.isNaN(parsed) && parsed > maxVal ? parsed : maxVal;
    }, 0);

    const paymentMethod = incoming.paymentMethod === 'TUNAI' ? 'TUNAI' : 'QRIS';
    const initialStatus = paymentMethod === 'TUNAI' && incoming.status !== 'Diproses' && incoming.status !== 'Selesai'
      ? 'Menunggu Tunai'
      : (incoming.status === 'Selesai' ? 'Selesai' : 'Diproses');

    const queueNumber = String(maxExistingQueue + 1).padStart(3, '0');
    const newOrder = {
      orderId: incoming.orderId,
      queueNumber,
      customerName: incoming.customerName || 'Pelanggan Q-MATE',
      customerEmail: incoming.customerEmail || 'pelanggan@qmate.com',
      paymentMethod,
      items: Array.isArray(incoming.items) ? incoming.items : [],
      totalAmount: Number(incoming.totalAmount) || 0,
      createdAt: incoming.createdAt || now.toISOString(),
      date: incoming.date || now.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }),
      time: incoming.time || now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }).replace(':', '.'),
      status: initialStatus
    };

    orders.unshift(newOrder);
    writeOrders(orders);

    if (newOrder.status !== 'Menunggu Tunai') {
      if (!sales.some((s) => s.orderId === newOrder.orderId)) {
        sales.unshift(newOrder);
        writeSales(sales);
      }
    }

    return res.json({ success: true, data: newOrder });
  }

  return res.json({ success: true, data: exists });
});

// Update status pesanan + kirim email struk saat Tunai dikonfirmasi kasir
app.patch('/api/orders/:orderId', async (req, res) => {
  const { orderId } = req.params;
  const requestedStatus = (req.body && req.body.status) ? req.body.status : 'Selesai';
  const orders = readOrders();
  const target = orders.find((o) => o.orderId === orderId);

  if (!target) {
    return res.status(404).json({ success: false, message: 'Pesanan tidak ditemukan' });
  }

  const wasPendingCash = target.paymentMethod === 'TUNAI' && target.status !== 'Diproses' && target.status !== 'Selesai';
  target.status = requestedStatus === 'Diproses' ? 'Diproses' : 'Selesai';
  writeOrders(orders);

  const sales = readSales();
  const saleTarget = sales.find((s) => s.orderId === orderId);
  if (saleTarget) {
    saleTarget.status = target.status;
    writeSales(sales);
  } else {
    sales.unshift({ ...target });
    writeSales(sales);
  }

  let emailResult = null;
  if (target.status === 'Diproses' && (wasPendingCash || target.paymentMethod === 'TUNAI')) {
    try {
      emailResult = await sendCashOrderEmail(target);
      if (emailResult && !emailResult.sent) {
        console.error('Email struk tunai tidak terkirim:', emailResult.reason);
      } else {
        console.log('Email struk tunai terkirim:', emailResult.id || target.orderId);
      }
    } catch (err) {
      console.error('Gagal mengirim email struk tunai:', err.message);
      emailResult = { sent: false, reason: err.message };
    }
  }

  res.json({ success: true, data: target, email: emailResult });
});

// Reset antrean aktif ke #001 (arsip omset tetap aman)
app.post('/api/orders/reset', (req, res) => {
  try {
    const { resetPin } = req.body || {};
    const validResetPin = String(process.env.RESET_PIN || '9988').trim();

    if (!resetPin || String(resetPin).trim() !== validResetPin) {
      return res.status(401).json({
        success: false,
        message: 'PIN rahasia reset salah'
      });
    }

    writeOrders([]);
    return res.json({
      success: true,
      message: 'Antrean berhasil direset ke #001'
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: 'Gagal mereset antrean'
    });
  }
});

// Hapus seluruh riwayat omset & penjualan
app.post('/api/sales/clear', (req, res) => {
  try {
    const { resetPin } = req.body || {};
    const validResetPin = String(process.env.RESET_PIN || '9988').trim();

    if (!resetPin || String(resetPin).trim() !== validResetPin) {
      return res.status(401).json({
        success: false,
        message: 'PIN rahasia salah'
      });
    }

    writeSales([]);
    return res.json({
      success: true,
      message: 'Riwayat omset dan data pembeli berhasil dihapus'
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: 'Gagal menghapus riwayat penjualan'
    });
  }
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Q-MATE server running on port ${PORT}`);
});