---
"@loopress/wordpress-plugin": minor
---

Pushing a changed menu keeps the id of the items still in the file, and the data other plugins attached to them (an icon, a mega menu). Before, every item was created again and that data was lost. An item is recognized by what it links to, its fields and its place, never guessed between two that could be the same one.
