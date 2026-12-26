import express from 'express';
import cors from 'cors';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const baseDir = path.resolve(__dirname, '..', 'api_server');

const connectDB = require(path.join(baseDir, 'config', 'mongo.js'));
const authRoutes = require(path.join(baseDir, 'routes', 'authRoutes.js'));
const productRoutes = require(path.join(baseDir, 'routes', 'productRoutes.js'));
const categoryRoutes = require(path.join(baseDir, 'routes', 'categoryRoutes.js'));
const orderRoutes = require(path.join(baseDir, 'routes', 'orderRoutes.js'));
const couponRoutes = require(path.join(baseDir, 'routes', 'couponRoutes.js'));
const analyticsRoutes = require(path.join(baseDir, 'routes', 'analyticsRoutes.js'));
const wishlistRoutes = require(path.join(baseDir, 'routes', 'wishlistRoutes.js'));
const loyaltyRoutes = require(path.join(baseDir, 'routes', 'loyaltyRoutes.js'));
const chatRoutes = require(path.join(baseDir, 'routes', 'chatRoutes.js'));
const serialRoutes = require(path.join(baseDir, 'routes', 'serialRoutes.js'));
const notificationRoutes = require(path.join(baseDir, 'routes', 'notificationRoutes.js'));
const settingsRoutes = require(path.join(baseDir, 'routes', 'settingsRoutes.js'));
const exportRoutes = require(path.join(baseDir, 'routes', 'exportRoutes.js'));
const twoFactorRoutes = require(path.join(baseDir, 'routes', 'twoFactorRoutes.js'));

const app = express();

app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

let isConnected = false;
app.use(async (req, res, next) => {
  if (!isConnected) {
    try {
      await connectDB();
      isConnected = true;
    } catch (e) {
      console.warn('MongoDB connect warning:', e.message);
    }
  }
  next();
});

app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/coupons', couponRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/wishlist', wishlistRoutes);
app.use('/api/loyalty', loyaltyRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/serial', serialRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/export', exportRoutes);
app.use('/api/2fa', twoFactorRoutes);

app.get('/api/health', (req, res) => {
  res.json({
    status: 'online',
    platform: 'Vercel Serverless Function',
    database: 'MongoDB Atlas',
    storeName: 'XERVALI',
    timestamp: new Date().toISOString()
  });
});

export default app;
