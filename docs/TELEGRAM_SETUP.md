# Настройка Telegram-бота, формы обратной связи (Cloudflare Worker) и автопостинга в @RedB0ar

В коде сайта и репозитория уже всё готово. Остаётся сделать **три бесплатных шага** (около 10 минут), не требующих привязки карты.

---

## Шаг 1. Создать Telegram-бота и добавить его в @RedB0ar

1. Откройте [@BotFather](https://t.me/BotFather) в Telegram и отправьте `/newbot`.
2. Задайте имя (например, `Редакция Красного Кабана`) и username с окончанием `bot` (например, `RedB0arFeedbackBot`).
3. Скопируйте выданный токен вида `1234567890:AAF...` — это **`TELEGRAM_BOT_TOKEN`**.
4. Откройте канал `@RedB0ar` → **Управление каналом → Администраторы → Добавить администратора**, найдите своего бота и оставьте ему право **Публикация сообщений**.
5. Узнайте свой числовой ID в Telegram (**`TELEGRAM_ADMIN_CHAT_ID`**):
   - Откройте бота [@userinfobot](https://t.me/userinfobot) или напишите вашему новому боту `/start` и откройте в браузере `https://api.telegram.org/bot<ВАШ_ТОКЕН>/getUpdates` — число `chat.id` и есть ваш `TELEGRAM_ADMIN_CHAT_ID`.
   - *(Если хотите, чтобы обращения приходили не в личку, а в закрытую группу редакции — добавьте бота в группу и возьмите отрицательный `chat.id` этой группы вида `-100...`.)*

---

## Шаг 2. Задеплоить Cloudflare Worker для формы `/feedback/`

1. Зарегистрируйтесь / войдите на [dash.cloudflare.com](https://dash.cloudflare.com/) (бесплатный тариф Workers: **100 000 запросов в сутки**).
2. Перейдите в **Workers & Pages → Create → Create Worker**, назовите `redboar-feedback` и нажмите **Deploy**.
3. Нажмите **Edit code** и вставьте содержимое файла [`cloudflare-worker/feedback-worker.js`](../cloudflare-worker/feedback-worker.js), затем нажмите **Deploy**.
4. Откройте вкладку **Settings → Variables and Secrets** у вашего Worker и добавьте переменные:
   - `TELEGRAM_BOT_TOKEN` *(Type: **Secret**)* — токен бота из шага 1.
   - `TELEGRAM_ADMIN_CHAT_ID` *(Type: **Secret**)* — ваш `chat_id` из шага 1.
   - `ALLOWED_ORIGIN` *(Type: **Text**, опционально)* — `https://redboar.blog`.
5. Скопируйте публичный URL Worker-а вида `https://redboar-feedback.<ваш-субдомен>.workers.dev` и пропишите его в `hugo.toml`:
   ```toml
   feedback_endpoint = "https://redboar-feedback.<ваш-субдомен>.workers.dev"
   telegram_bot = "RedB0arFeedbackBot"
   ```
   После пуша в `main` форма на `https://redboar.blog/feedback/` начнёт отправлять заявки напрямую в ваш Telegram.

### Дополнительно: чтобы читатели могли писать боту прямо из описания `@RedB0ar`
Тот же Worker уже умеет принимать личные сообщения из Telegram по адресу `/webhook` (и даже доставлять ваши ответы через Reply обратно читателю!). Чтобы включить:
1. Вставьте в браузер ссылку:
   ```text
   https://api.telegram.org/bot<ВАШ_ТОКЕН>/setWebhook?url=https://redboar-feedback.<ваш-субдомен>.workers.dev/webhook
   ```
2. Добавьте строчку `@RedB0arFeedbackBot` в описание канала `@RedB0ar` («Предложить видео или связаться с редакцией»).

---

## Шаг 3. Включить автопостинг новых статей в `@RedB0ar`

1. Откройте репозиторий на GitHub → **Settings → Secrets and variables → Actions → Secrets**.
2. Нажмите **New repository secret**:
   - Name: `TELEGRAM_BOT_TOKEN`
   - Secret: токен вашего бота из шага 1.
3. *(Опционально, если сменится адрес канала)* во вкладке **Variables** можно задать `TELEGRAM_CHANNEL_ID` (по умолчанию уже используется `@RedB0ar`).
4. **Проверка:** зайдите в **Actions → Автопостинг в Telegram → Run workflow**, выберите `article: latest` (при желании сначала отметьте `dry_run: true`, затем снимите галочку) — самая свежая статья сразу опубликуется в `@RedB0ar` с обложкой, описанием, тегами и кнопкой «Читать статью →».

Далее при добавлении каждой новой статьи в `main` (после успешной сборки `Публикация сайта`) анонс будет выходить в `@RedB0ar` автоматически. Редактирование старых статей или добавление MP3-аудио к уже вышедшей статье повторный пост не вызывает.
