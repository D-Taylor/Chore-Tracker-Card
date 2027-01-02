import { html } from 'lit';
import emojiData from '@emoji-mart/data';
import { Picker } from 'emoji-mart';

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

export function getChoreEmoji(title) {
  const lower = String(title || '').toLowerCase();
  for (const [emoji, words] of Object.entries(CHORE_EMOJIS)) {
    if (words.some(word => lower.includes(word))) return emoji;
  }
  return '📋';
}

// The card saves an emoji with every chore, but chores created earlier or
// through a service call may not have one.
export function choreEmoji(chore) {
  return chore.emoji || getChoreEmoji(chore.title);
}

export function emojiInput(id, value, onSelect) {
  return html`
    <div class="emoji-field">
      <div class="emoji-input-row">
        <input class="form-input" id=${id} .value=${value || ''} />
        <button type="button" class="secondary-btn" aria-expanded="false"
          @click=${e => toggleEmojiPicker(e, onSelect)}>Pick emoji</button>
      </div>
      <div class="emoji-picker" hidden></div>
    </div>
  `;
}

function toggleEmojiPicker(event, onSelect) {
  const button = event.currentTarget;
  const container = button.closest('.emoji-field').querySelector('.emoji-picker');
  container.hidden = !container.hidden;
  if (!container.hidden && !container.firstChild) {
    container.appendChild(new Picker({
      data: emojiData,
      locale: 'en',
      dynamicWidth: true,
      previewPosition: 'none',
      onEmojiSelect: emoji => {
        onSelect(emoji.native);
        container.hidden = true;
        button.setAttribute('aria-expanded', 'false');
        button.focus();
      },
    }));
  }
  button.setAttribute('aria-expanded', String(!container.hidden));
}
