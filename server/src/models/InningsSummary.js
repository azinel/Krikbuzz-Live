import mongoose from 'mongoose';

const inningsSummarySchema = new mongoose.Schema(
  {
    match: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Match',
      required: [true, 'Match reference is required'],
    },
    matchId: {
      type: String,
      required: [true, 'matchId is required'],
      trim: true,
      lowercase: true,
      minlength: [1, 'matchId cannot be empty'],
      maxlength: [64, 'matchId must be at most 64 characters'],
    },
    cycleStartSeq: {
      type: Number,
      required: [true, 'cycleStartSeq is required'],
      default: 0,
      min: [0, 'cycleStartSeq cannot be negative'],
      validate: {
        validator: Number.isInteger,
        message: 'cycleStartSeq must be an integer',
      },
    },
    innings: {
      type: Number,
      required: [true, 'Innings is required'],
      min: [1, 'Innings must be at least 1'],
      max: [4, 'Innings cannot exceed 4'],
      validate: {
        validator: Number.isInteger,
        message: 'Innings must be an integer',
      },
    },
    status: {
      type: String,
      enum: {
        values: ['pending', 'completed', 'failed'],
        message: 'Invalid summary status',
      },
      default: 'pending',
      required: true,
      index: true,
    },
    battingTeam: {
      type: String,
      trim: true,
      default: '',
    },
    bowlingTeam: {
      type: String,
      trim: true,
      default: '',
    },
    runs: {
      type: Number,
      default: 0,
      min: [0, 'Runs cannot be negative'],
    },
    wickets: {
      type: Number,
      default: 0,
      min: [0, 'Wickets cannot be negative'],
      max: [10, 'Wickets cannot exceed 10'],
    },
    overs: {
      type: Number,
      default: 0,
      min: [0, 'Overs cannot be negative'],
    },
    balls: {
      type: Number,
      default: 0,
      min: [0, 'Balls cannot be negative'],
      max: [5, 'Balls must be between 0 and 5'],
    },
    target: {
      type: Number,
      default: null,
      min: [1, 'Target must be at least 1'],
    },
    lastSeq: {
      type: Number,
      default: 0,
      min: [0, 'lastSeq cannot be negative'],
    },
    totalBallsRecorded: {
      type: Number,
      default: 0,
      min: [0, 'totalBallsRecorded cannot be negative'],
    },
    overview: {
      type: String,
      trim: true,
      default: '',
      maxlength: [600, 'Overview must be at most 600 characters'],
    },
    highlights: {
      type: [String],
      default: [],
      validate: {
        validator(items) {
          if (!Array.isArray(items)) return false;
          if (this.status === 'completed') {
            if (items.length !== 3) return false;
            const normalized = new Set();
            for (const item of items) {
              if (typeof item !== 'string') return false;
              const trimmed = item.trim();
              if (!trimmed || trimmed.length > 240) return false;
              normalized.add(trimmed.toLowerCase());
            }
            return normalized.size === 3;
          }
          return items.length <= 3;
        },
        message: 'Completed innings summaries must contain exactly 3 distinct highlights',
      },
    },
    failureReason: {
      type: String,
      trim: true,
      default: '',
      maxlength: [80, 'failureReason must be at most 80 characters'],
    },
    generatedAt: {
      type: Date,
      default: null,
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

// Guarantees strictly one summary per match, simulator cycle, and innings.
inningsSummarySchema.index(
  { match: 1, cycleStartSeq: 1, innings: 1 },
  { unique: true }
);
inningsSummarySchema.index({ match: 1, cycleStartSeq: -1, innings: 1 });

const InningsSummary = mongoose.model('InningsSummary', inningsSummarySchema);

export default InningsSummary;
