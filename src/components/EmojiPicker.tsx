import { useState } from "preact/hooks";
import { UNICODE_EMOJIS } from "../services/emojiCache";
import { useEscapeKey } from "../utils/modal";

interface EmojiPickerProps {
  customEmojis: Map<string, string>;
  onSelect: (token: string) => void;
  onClose: () => void;
}

export function EmojiPicker({ customEmojis, onSelect, onClose }: EmojiPickerProps) {
  useEscapeKey(onClose);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();

  const unicodeMatches = q
    ? UNICODE_EMOJIS.filter((e) => e.name.includes(q) || e.category.toLowerCase().includes(q))
    : UNICODE_EMOJIS;

  const customMatches = [...customEmojis.entries()].filter(([sc]) => !q || sc.toLowerCase().includes(q));

  return (
    <div className="emoji-popover" role="dialog" aria-label="Emoji picker">
      <div style={{ display: "flex", gap: "6px" }}>
        <input
          type="text"
          className="input"
          placeholder="Search emoji..."
          value={query}
          onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          autoFocus
        />
        <button type="button" className="btn sm" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="emoji-grid">
        {unicodeMatches.map((item) => (
          <button
            key={item.char}
            type="button"
            className="emoji-cell"
            title={item.name}
            onClick={() => {
              onSelect(item.char);
              onClose();
            }}
          >
            {item.char}
          </button>
        ))}
        {customMatches.map(([shortcode, url]) => (
          <button
            key={shortcode}
            type="button"
            className="emoji-cell"
            title={`:${shortcode}:`}
            onClick={() => {
              onSelect(`:${shortcode}:`);
              onClose();
            }}
          >
            <img src={url} alt={`:${shortcode}:`} />
          </button>
        ))}
      </div>
    </div>
  );
}
