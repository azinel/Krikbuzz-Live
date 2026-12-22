import mongoose from 'mongoose';

const predictionSchema = new mongoose.Schema(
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
    cycleStartSeq: {
      type: Number,
      required: true,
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
    over: {
      type: Number,
      required: [true, 'Over number is required'],
      min: [0, 'Over number cannot be negative'],
      validate: {
        validator: Number.isInteger,
        message: 'Over number must be an integer',
      },
    },
    bucket: {
      type: String,
      enum: {
        values: ['0-5', '6-10', '11+'],
        message: 'Bucket must be one of: 0-5, 6-10, 11+',
      },
      required: [true, 'Prediction bucket is required'],
    },
    points: {
      type: Number,
      default: 0,
      min: [0, 'Points cannot be negative'],
    },
    status: {
      type: String,
      enum: {
        values: ['pending', 'won', 'lost', 'void'],
        message: 'Invalid prediction status',
      },
      default: 'pending',
      required: true,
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

// One prediction per user per match cycle per innings per over.
predictionSchema.index(
  { user: 1, match: 1, cycleStartSeq: 1, innings: 1, over: 1 },
  { unique: true }
);
predictionSchema.index({
  match: 1,
  cycleStartSeq: 1,
  innings: 1,
  over: 1,
  status: 1,
});

const Prediction = mongoose.model('Prediction', predictionSchema);

export default Prediction;
