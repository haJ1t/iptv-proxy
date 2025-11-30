// server.js - FULL VERSION WITH TS STREAMING FIX
const express = require('express');
const cors = require('cors');
const axios = require('axios');
const { URL } = require('url');

const app = express();
const PORT = 3001;

// CORS - Tüm originlere izin ver
app.use(cors());

// Body parser
app.use(express.json());

// 🔥 M3U8 içeriğini parse et ve URL'leri proxy'le
function parseAndProxyM3U8(content, originalUrl) {
  try {
    const baseUrl = new URL(originalUrl);
    const baseDir = baseUrl.pathname.substring(0, baseUrl.pathname.lastIndexOf('/'));
    
    const lines = content.split('\n');
    const proxiedLines = lines.map(line => {
      const trimmed = line.trim();
      
      // Comment veya boş satır
      if (!trimmed || trimmed.startsWith('#')) {
        return line;
      }

      let fullUrl;
      
      // Absolute URL (http:// veya https://)
      if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        fullUrl = trimmed;
      }
      // Relative URL - root'tan başlıyor (/)
      else if (trimmed.startsWith('/')) {
        fullUrl = `${baseUrl.protocol}//${baseUrl.host}${trimmed}`;
      }
      // Relative URL - dosya adı
      else {
        fullUrl = `${baseUrl.protocol}//${baseUrl.host}${baseDir}/${trimmed}`;
      }

      // Proxy ile wrap et
      return `http://localhost:${PORT}/proxy?url=${encodeURIComponent(fullUrl)}`;
    });

    return proxiedLines.join('\n');
  } catch (err) {
    console.error('❌ M3U8 parse hatası:', err.message);
    return content; // Hata durumunda orijinal içeriği dön
  }
}

// 🎯 Ana Proxy Endpoint
app.get('/proxy', async (req, res) => {
  const { url } = req.query;

  if (!url) {
    return res.status(400).json({ error: 'URL parametresi gerekli' });
  }

  console.log('📡 Proxy isteği:', url);

  try {
    // M3U8 mi TS mi kontrol et
    const isM3U8 = url.includes('.m3u8');
    
    // Axios config
    const axiosConfig = {
      responseType: isM3U8 ? 'text' : 'stream',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Accept-Encoding': 'identity', // 🔥 Compression kapalı - RAW data
        'Connection': 'keep-alive',
        'Range': req.headers.range || '', // Range request desteği
      },
      timeout: 20000,
      maxRedirects: 5,
      decompress: false, // 🔥 Otomatik decompress kapalı
      validateStatus: (status) => status < 500,
    };

    const response = await axios.get(url, axiosConfig);

    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS, HEAD');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Accept-Encoding');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    // 🔥 M3U8 Dosyası
    if (isM3U8) {
      console.log('📝 M3U8 parse ediliyor...');
      
      const content = response.data;
      const proxiedContent = parseAndProxyM3U8(content, url);
      
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Content-Length', Buffer.byteLength(proxiedContent));
      res.send(proxiedContent);
      
      console.log('✅ M3U8 proxy başarılı');
    } 
    // 🔥 TS Fragment (Video Segment)
    else {
      console.log('📦 TS fragment streaming...');
      
      // Original headers'ı kopyala
      if (response.headers['content-length']) {
        res.setHeader('Content-Length', response.headers['content-length']);
      }
      
      if (response.headers['content-range']) {
        res.setHeader('Content-Range', response.headers['content-range']);
      }
      
      // TS specific headers
      res.setHeader('Content-Type', 'video/mp2t');
      res.setHeader('Accept-Ranges', 'bytes');
      
      // Stream error handling
      response.data.on('error', (err) => {
        console.error('❌ Stream error:', err.message);
        if (!res.headersSent) {
          res.status(500).end();
        }
      });
      
      // Stream'i doğrudan pipe et
      response.data.pipe(res);
      
      // Stream tamamlandığında
      response.data.on('end', () => {
        console.log('✅ TS fragment tamamlandı');
      });
      
      // Client bağlantıyı kestiyse
      req.on('close', () => {
        console.log('⚠️ Client bağlantıyı kesti');
        response.data.destroy();
      });
    }

  } catch (error) {
    console.error('❌ Proxy hatası:', error.message);
    
    // Detaylı hata logu
    if (error.response) {
      console.error('   Status:', error.response.status);
      console.error('   StatusText:', error.response.statusText);
      console.error('   Headers:', error.response.headers);
    } else if (error.request) {
      console.error('   Request yapıldı ama cevap alınamadı');
    } else {
      console.error('   Request oluşturulamadı:', error.message);
    }
    
    // Response gönder
    if (!res.headersSent) {
      if (error.response) {
        res.status(error.response.status).json({ 
          error: 'Stream hatası',
          status: error.response.status,
          message: error.message,
          url: url
        });
      } else if (error.code === 'ECONNREFUSED') {
        res.status(503).json({ 
          error: 'Bağlantı reddedildi',
          message: 'Stream server\'a ulaşılamıyor',
          url: url
        });
      } else if (error.code === 'ETIMEDOUT') {
        res.status(504).json({ 
          error: 'Zaman aşımı',
          message: 'Stream server yanıt vermiyor',
          url: url
        });
      } else {
        res.status(500).json({ 
          error: 'Proxy hatası',
          message: error.message,
          url: url
        });
      }
    }
  }
});

// OPTIONS request için (CORS preflight)
app.options('/proxy', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS, HEAD');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Accept-Encoding');
  res.sendStatus(200);
});

// HEAD request için (bazı player'lar önce HEAD request yapar)
app.head('/proxy', async (req, res) => {
  const { url } = req.query;

  if (!url) {
    return res.status(400).end();
  }

  try {
    const response = await axios.head(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      timeout: 5000,
    });

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', response.headers['content-type'] || 'application/octet-stream');
    
    if (response.headers['content-length']) {
      res.setHeader('Content-Length', response.headers['content-length']);
    }
    
    res.setHeader('Accept-Ranges', 'bytes');
    res.sendStatus(200);
  } catch (error) {
    console.error('❌ HEAD request hatası:', error.message);
    res.status(500).end();
  }
});

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ 
    status: 'ok', 
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    memory: process.memoryUsage()
  });
});

// Root endpoint
app.get('/', (req, res) => {
  res.json({ 
    message: '🎬 IPTV Proxy Server',
    version: '2.0.0',
    endpoints: {
      proxy: '/proxy?url=YOUR_STREAM_URL',
      health: '/health'
    },
    status: 'running'
  });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({ 
    error: 'Endpoint bulunamadı',
    path: req.path,
    method: req.method
  });
});

// Error handler
app.use((err, req, res, next) => {
  console.error('❌ Server hatası:', err);
  res.status(500).json({ 
    error: 'Internal server error',
    message: err.message 
  });
});

// Server'ı başlat
app.listen(PORT, () => {
  console.log('');
  console.log('═══════════════════════════════════════════════');
  console.log('🚀 IPTV Proxy Server Başlatıldı');
  console.log('═══════════════════════════════════════════════');
  console.log(`📡 Server URL: http://localhost:${PORT}`);
  console.log(`🔗 Proxy Endpoint: http://localhost:${PORT}/proxy?url=YOUR_URL`);
  console.log(`💚 Health Check: http://localhost:${PORT}/health`);
  console.log('═══════════════════════════════════════════════');
  console.log('');
  console.log('📝 Loglar:');
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('⚠️ SIGTERM sinyali alındı, server kapatılıyor...');
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('⚠️ SIGINT sinyali alındı, server kapatılıyor...');
  process.exit(0);
});
