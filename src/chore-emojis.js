const CHORE_EMOJIS = {
  '🧹': ['vacuum', 'sweep', 'dust'],
  '🪣': ['mop'],
  '🫧': ['wash'],
  '🧴': ['sanitize', 'disinfect', 'clorox'],
  '🍽️': ['dish'],
  '👨‍🍳': ['cook'],
  '🍳': ['kitchen'],
  '🗑️': ['trash', 'garbage'],
  '♻️': ['recycling', 'recycle'],
  '🛒': ['groceries', 'grocery'],
  '👕': ['laundry', 'clothes', 'fold'],
  '👔': ['iron'],
  '🚽': ['bathroom', 'toilet'],
  '🚿': ['shower'],
  '🛁': ['bath'],
  '🚰': ['sink'],
  '🌿': ['lawn', 'mow'],
  '🌱': ['garden', 'plant'],
  '💧': ['water'],
  '🍂': ['rake', 'raking'],
  '❄️': ['snow'],
  '🐾': ['pet'],
  '🐕': ['dog'],
  '🐈': ['cat'],
  '🐟': ['fish'],
  '🥣': ['feed'],
  '🦮': ['walk'],
  '🐱': ['litter'],
  '📕': ['homework', 'school'],
  '📖': ['study', 'study', 'read'],
  '🎵': ['practice', 'music'],
  '📦': ['organize', 'organizing', 'declutter'],
  '🗂️': ['tidy', 'tidying', 'sort'],
  '🛏️': ['bedroom', 'bed'],
  '🏠': ['room'],
  '📬': ['mail'],
  '🚗': ['car'],
  '🪟': ['window'],
  '🧽': ['clean', 'scrub', 'wipe', 'wiping', 'counter'],
};

function getChoreEmoji(title) {
  const lower = String(title || '').toLowerCase();
  for (const [emoji, words] of Object.entries(CHORE_EMOJIS)) {
    if (words.some(word => lower.includes(word))) return emoji;
  }
  return '📋';
}

export function cacheChoreEmoji(chore) {
  if (!chore.autoEmoji || chore.autoEmojiTitle !== chore.title) {
    chore.autoEmoji = getChoreEmoji(chore.title);
    chore.autoEmojiTitle = chore.title;
  }
}

export function cacheChoreEmojis(data) {
  for (const chore of [...(data.chores || []), ...(data.pool || [])]) cacheChoreEmoji(chore);
  return data;
}
