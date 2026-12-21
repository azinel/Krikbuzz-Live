import mongoose from 'mongoose';

const chatSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
    },
    match: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Match',
      required: [true, 'Match reference is required'],
    },
    text: {
      type: String,
      required: [true, 'Message text is required'],
      trim: true,
      minlength: [1, 'Message cannot be empty'],
      maxlength: [500, 'Message must be at most 500 characters'],
    },
    moderationStatus: {
      type: String,
      enum: {
        values: ['visible', 'pending', 'flagged', 'hidden', 'deleted'],
        message: 'Invalid moderation status',
      },
      default: 'visible',
      required: true,
    },
    timestamp: {
      type: Date,
      required: true,
      default: Date.now,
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

// Supports chronological match chat retrieval (full and moderation-filtered).
chatSchema.index({ match: 1, timestamp: 1 });
chatSchema.index({ match: 1, moderationStatus: 1, timestamp: 1 });

const Chat = mongoose.model('Chat', chatSchema);

export default Chat;
