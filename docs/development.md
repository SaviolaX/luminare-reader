# Розробка, збірка та тести

[← README](../README.md) · [Публікація релізів](publishing.md)

## Середовище та запуск

Потрібні Windows, Node.js 24 LTS та npm.

```sh
npm ci
npm run dev
```

## Команди

| Команда | Призначення |
| --- | --- |
| `npm run typecheck` | Перевірка типів |
| `npm run build` | Збірка коду в `out/` |
| `npm run dist:win` | Windows x64 `.exe` у `release/` |
| `npm run test:package` | Перевірка зібраного застосунку після `dist:win` |
| `npm run test:updates` | Згода на оновлення, прогрес, тихе встановлення, помилки та IPC; updater підмінено |
| `npm run test:books` | EPUB: імпорт, бібліотека, читання та збереження даних |
| `npm run test:markdown` | Markdown: імпорт, читання, збереження й некоректні файли |
| `npm run test:fb2` | FB2/ZIP: кодування, обкладинки, розділи, виноски, пошук і збереження |
| `npm run test:pdf` | PDF: читання, зміст, скрол, хайлайти, нотатки, перезапуск, резервна копія |
| `npm run test:pdf:package` | PDF-сценарії в зібраному `.exe` після `dist:win` |
| `npm run test:pdf:file` | Реальна локальна PDF-книга; необов’язковий шлях після `--` |
| `npm run test:windows` | Геометрія вікон, верхня панель, меню та перевірка кольорів IPC |
| `npm run test:accessibility` | Масштабування та клавіатурна навігація |
| `npm run test:backup` | Резервне копіювання та відновлення |

## Підготовка тестів

Перед тестами інтерфейсу виконайте `npm run build`; перед packaged-тестами —
`npm run dist:win`. Markdown, FB2 і PDF-тести створюють власні документи.
Для `test:books`, `test:windows`, `test:accessibility` і `test:backup`
покладіть EPUB у `test-books/`.

Тести використовують окремі профілі. Папка `test-books/` ігнорується Git;
приватні книги не потрібні для CI. Звіти про виконані перевірки
та невирішені задачі зберігаються в [TASKS.md](../TASKS.md).

### PDF на реальних файлах

```sh
npm run test:pdf:file
npm run test:pdf:file -- "шлях/до/книги.pdf"
```

Типовий файл — `test-books/Pyschology-of-Intelligence-Analysis.pdf`.
Цей тест не запускається в CI; використовує ізольований профіль
і перевіряє незмінність SHA-256 книги.
Великі документи, скани, кириличні шрифти й захищені PDF потребують
додаткових перевірок на реальних файлах.

## GitHub Actions

Workflow **Publish Release** перевіряє типи та механізм оновлень,
збирає Windows-застосунок, запускає `test:markdown`, `test:fb2`, `test:pdf`,
`test:package` і `test:pdf:package`. Він запускається вручну;
звичайний push не запускає збірку.
