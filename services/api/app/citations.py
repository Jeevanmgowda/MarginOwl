import re

MARKER = re.compile(r"\[\s*(P\d+(?:\s*[,;]\s*P\d+)*)\s*\]")
INSUFFICIENT = "[INSUFFICIENT]"
MAX_MARKER = 40


class CitationFilter:
    """Checks citation markers while an answer streams.

    Known ids are kept in the form [P1]; ids the model was never given are removed. Text after an unclosed "["
    is held back until it is clear whether it is a marker.
    """

    def __init__(self, allowed: set[str]):
        self.allowed = allowed
        self.used: list[str] = []
        self.insufficient = False
        self._held = ""

    def feed(self, text: str) -> str:
        self._held += text
        out = ""
        while (start := self._held.find("[")) >= 0:
            end = self._held.find("]", start)
            if end < 0:
                if len(self._held) - start <= MAX_MARKER:
                    out += self._held[:start]
                    self._held = self._held[start:]
                    return out
                end = start  # too long to be a marker, so release the bracket as ordinary text
            out += self._held[:start] + self._resolve(self._held[start : end + 1])
            self._held = self._held[end + 1 :]
        out += self._held
        self._held = ""
        return out

    def flush(self) -> str:
        rest, self._held = self._held, ""
        return rest

    def _resolve(self, token: str) -> str:
        if token == INSUFFICIENT:
            self.insufficient = True
            return ""
        match = MARKER.fullmatch(token)
        if not match:
            return token
        labels = [label for label in re.findall(r"P\d+", match[1]) if label in self.allowed]
        self.used += [label for label in labels if label not in self.used]
        return "".join(f"[{label}]" for label in labels)
