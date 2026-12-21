import mongoose from 'mongoose';

const extrasSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: {
        values: ['none', 'wide', 'no_ball', 'bye', 'leg_bye', 'penalty'],
        message: 'Invalid extras type',
      },
      default: 'none',
      required: true,
    },
    runs: {
      type: Number,
      default: 0,
      min: [0, 'Extra runs cannot be negative'],
      validate: {
        validator: Number.isInteger,
        message: 'Extra runs must be an integer',
      },
    },
  },
  { _id: false }
);

const wicketSchema = new mongoose.Schema(
  {
    isWicket: {
      type: Boolean,
      default: false,
      required: true,
    },
    kind: {
      type: String,
      enum: {
        values: [
          'none',
          'bowled',
          'caught',
          'lbw',
          'run_out',
          'stumped',
          'hit_wicket',
          'other',
        ],
        message: 'Invalid wicket kind',
      },
      default: 'none',
      required: true,
    },
    playerOut: {
      type: String,
      trim: true,
      default: '',
      maxlength: [100, 'playerOut must be at most 100 characters'],
    },
  },
  { _id: false }
);

const ballSchema = new mongoose.Schema(
  {
    match: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Match',
      required: [true, 'Match reference is required'],
    },
    seq: {
      type: Number,
      required: [true, 'Sequence number (seq) is required'],
      min: [1, 'seq must be at least 1'],
      validate: {
        validator: Number.isInteger,
        message: 'seq must be an integer',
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
    over: {
      type: Number,
      required: [true, 'Over number is required'],
      min: [0, 'Over number cannot be negative'],
      validate: {
        validator: Number.isInteger,
        message: 'Over number must be an integer',
      },
    },
    ball: {
      type: Number,
      required: [true, 'Ball number is required'],
      min: [1, 'Ball number must be at least 1'],
      max: [6, 'Ball number cannot exceed 6'],
      validate: {
        validator: Number.isInteger,
        message: 'Ball number must be an integer',
      },
    },
    runs: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'Runs cannot be negative'],
      max: [7, 'Runs off a single ball cannot exceed 7'],
      validate: {
        validator: Number.isInteger,
        message: 'Runs must be an integer',
      },
    },
    extras: {
      type: extrasSchema,
      default: () => ({}),
    },
    wicket: {
      type: wicketSchema,
      default: () => ({}),
    },
    commentary: {
      type: String,
      trim: true,
      default: '',
      maxlength: [500, 'Commentary must be at most 500 characters'],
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

// Guarantees unique event ordering per match and supports ordered replay queries.
ballSchema.index({ match: 1, seq: 1 }, { unique: true });
ballSchema.index({ match: 1, innings: 1, over: 1, ball: 1 });

const Ball = mongoose.model('Ball', ballSchema);

export default Ball;
