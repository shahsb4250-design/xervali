const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  password: { type: String },
  role: { type: String, default: 'customer' },
  isAdmin: { type: Boolean, default: false },
  googleId: { type: String },
  avatar: { type: String, default: '' },
  authProvider: { type: String, default: 'local' },
  twoFactorEnabled: { type: Boolean, default: false },
  twoFactorCodes: { type: [String], default: [] },
  createdAt: { type: String, default: () => new Date().toISOString() }
}, { _id: false, timestamps: true });

const categorySchema = new mongoose.Schema({
  _id: { type: String, required: true },
  name: { type: String, required: true },
  slug: { type: String, required: true },
  description: { type: String, default: '' }
}, { _id: false });

const reviewSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  user: { type: String, required: true },
  rating: { type: Number, required: true },
  comment: { type: String, required: true },
  date: { type: String, default: () => new Date().toISOString().split('T')[0] }
}, { _id: false });

const productSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  name: { type: String, required: true },
  category: { type: String, required: true },
  price: { type: Number, required: true },
  originalPrice: { type: Number },
  stock: { type: Number, default: 0 },
  rating: { type: Number, default: 5 },
  numReviews: { type: Number, default: 0 },
  isFeatured: { type: Boolean, default: false },
  brand: { type: String, default: 'XERVALI' },
  description: { type: String, default: '' },
  images: { type: [String], default: [] },
  reviews: { type: [reviewSchema], default: [] }
}, { _id: false, timestamps: true });

const orderItemSchema = new mongoose.Schema({
  product: { type: String, required: true },
  name: { type: String, required: true },
  image: { type: String },
  price: { type: Number, required: true },
  qty: { type: Number, required: true, default: 1 }
}, { _id: false });

const orderSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  orderNumber: { type: String, required: true },
  user: {
    _id: { type: String },
    name: { type: String },
    email: { type: String }
  },
  orderItems: { type: [orderItemSchema], default: [] },
  shippingAddress: { type: Object, default: {} },
  paymentMethod: { type: String, default: 'Stripe' },
  paymentResult: { type: Object, default: {} },
  itemsPrice: { type: Number, default: 0 },
  taxPrice: { type: Number, default: 0 },
  shippingPrice: { type: Number, default: 0 },
  discountAmount: { type: Number, default: 0 },
  totalPrice: { type: Number, default: 0 },
  isPaid: { type: Boolean, default: true },
  paidAt: { type: String },
  status: { type: String, default: 'Processing' },
  timeline: { type: [Object], default: [] },
  createdAt: { type: String, default: () => new Date().toISOString() }
}, { _id: false, timestamps: true });

const couponSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  code: { type: String, required: true, uppercase: true },
  discountPercent: { type: Number, default: 10 },
  discountValue: { type: Number, default: 10 },
  discountType: { type: String, default: 'percentage' },
  minPurchase: { type: Number, default: 0 },
  minOrder: { type: Number, default: 0 },
  expiryDate: { type: String, default: '2027-12-31' },
  isActive: { type: Boolean, default: true },
  usageCount: { type: Number, default: 0 }
}, { _id: false });

const wishlistSchema = new mongoose.Schema({
  userId: { type: String, required: true, unique: true },
  productIds: { type: [String], default: [] }
});

const loyaltySchema = new mongoose.Schema({
  userId: { type: String, required: true, unique: true },
  points: { type: Number, default: 450 }
});

const chatMessageSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  userId: { type: String, required: true },
  sender: { type: String, required: true },
  senderName: { type: String, required: true },
  text: { type: String, required: true },
  timestamp: { type: String, default: () => new Date().toISOString() },
  read: { type: Boolean, default: false }
}, { _id: false });

const notificationSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  type: { type: String, default: 'info' },
  title: { type: String, required: true },
  message: { type: String, required: true },
  link: { type: String },
  isRead: { type: Boolean, default: false },
  createdAt: { type: String, default: () => new Date().toISOString() }
}, { _id: false });

const settingsSchema = new mongoose.Schema({
  _id: { type: String, default: 'store_settings' },
  storeName: { type: String, default: 'XERVALI' },
  tagline: { type: String, default: 'Haute Horlogerie & Curated Leather Goods' },
  supportEmail: { type: String, default: 'syedismail12570@gmail.com' },
  currency: { type: String, default: 'USD' },
  taxRate: { type: Number, default: 8.5 },
  freeShippingThreshold: { type: Number, default: 500 }
}, { _id: false });

module.exports = {
  User: mongoose.models.User || mongoose.model('User', userSchema),
  Category: mongoose.models.Category || mongoose.model('Category', categorySchema),
  Product: mongoose.models.Product || mongoose.model('Product', productSchema),
  Order: mongoose.models.Order || mongoose.model('Order', orderSchema),
  Coupon: mongoose.models.Coupon || mongoose.model('Coupon', couponSchema),
  Wishlist: mongoose.models.Wishlist || mongoose.model('Wishlist', wishlistSchema),
  Loyalty: mongoose.models.Loyalty || mongoose.model('Loyalty', loyaltySchema),
  ChatMessage: mongoose.models.ChatMessage || mongoose.model('ChatMessage', chatMessageSchema),
  Notification: mongoose.models.Notification || mongoose.model('Notification', notificationSchema),
  Settings: mongoose.models.Settings || mongoose.model('Settings', settingsSchema)
};
