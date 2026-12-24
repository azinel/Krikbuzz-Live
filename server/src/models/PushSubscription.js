import mongoose from 'mongoose';

function isValidPushEndpoint(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:') return true;
    // Allow plain HTTP only on loopback for local development and tests.
    return (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

const pushSubscriptionSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true,
    },
    matchId: {
      type: String,
      required: [true, 'matchId is required'],
      trim: true,
      lowercase: true,
      minlength: [1, 'matchId cannot be empty'],
      maxlength: [64, 'matchId must be at most 64 characters'],
      match: [
        /^[a-z0-9-]+$/,
        'matchId may only contain lowercase letters, numbers, and hyphens',
      ],
      index: true,
    },
    endpoint: {
      type: String,
      required: [true, 'Subscription endpoint is required'],
      trim: true,
      maxlength: [2048, 'Endpoint must be at most 2048 characters'],
      validate: {
        validator: isValidPushEndpoint,
        message: 'Subscription endpoint must be a valid HTTPS URL',
      },
    },
    keys: {
      p256dh: {
        type: String,
        required: [true, 'p256dh key is required'],
        trim: true,
        maxlength: [512, 'p256dh key is too long'],
      },
      auth: {
        type: String,
        required: [true, 'auth key is required'],
        trim: true,
        maxlength: [256, 'auth key is too long'],
      },
    },
    expirationTime: {
      type: Number,
      default: null,
    },
    userAgent: {
      type: String,
      trim: true,
      default: '',
      maxlength: [300, 'userAgent must be at most 300 characters'],
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.__v;
        return ret;
      },
    },
  }
);

// Prevent duplicate subscriptions for the same browser endpoint and match.
pushSubscriptionSchema.index({ endpoint: 1, matchId: 1 }, { unique: true });
pushSubscriptionSchema.index({ user: 1, matchId: 1 });

const PushSubscription = mongoose.model(
  'PushSubscription',
  pushSubscriptionSchema
);

export default PushSubscription;
