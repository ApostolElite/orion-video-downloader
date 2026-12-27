# Публикация в Firefox Add-ons для пользователей Orion

Цель — установка из каталога Mozilla и проверка новых версий встроенной кнопкой Orion на iPhone. Публикация в GitHub Releases сама по себе не обновляет карточку Mozilla. У расширения нет собственного сервера обновлений.

## Публикация по подтверждению

Начиная с 1.3.3, новый GitHub Release содержит только установочный ZIP для Orion. Публикация в Firefox Add-ons запускается независимо.

1. Откройте [Actions → Publish to Firefox Add-ons](https://github.com/ApostolElite/orion-video-downloader/actions/workflows/firefox.yml) и нажмите **Run workflow**.
2. Оставьте **main**, поставьте галочку **Подтверждаю отправку последнего стабильного выпуска в публичный каталог Firefox Add-ons** и нажмите **Run workflow**.

Без галочки задание пропускается. При запуске GitHub Actions сам выбирает [последний стабильный выпуск](https://github.com/ApostolElite/orion-video-downloader/releases/latest) и показывает его тег в сводке. Для выбранного тега проверяются история main, версия манифеста и побайтное совпадение ZIP с выпуском. Пакет с настройками Firefox и архив исходников передаются Mozilla с помощью секретов AMO_JWT_ISSUER и AMO_JWT_SECRET. Следите за решением модераторов в [Developer Hub](https://addons.mozilla.org/developers/addon/orion-video-downloader/versions). Не запускайте повторно старые автоматические задания публикации из выпусков 1.3.1 и 1.3.2.

## Текст карточки

**Orion Video Downloader**

Находит видео на странице, выбирает лучшее доступное качество для каждой серии и помогает сохранять файлы с понятными названиями.

Откройте страницу с видео и нажмите плавающую кнопку. В панели можно выбрать качество, посмотреть кадр, скопировать прямую ссылку или изменить имя файла. Если на странице несколько серий, расширение попытается определить их порядок по названиям и ссылкам. Проверка качества и создание миниатюр могут расходовать трафик.

Поддерживаются прямые ссылки и отдельные варианты незашифрованного HLS VOD. Размер зависит от памяти и места на устройстве. DRM не поддерживается. Сохраняйте только материалы, которые вам разрешено скачивать. Независимый проект, без связи с Kagi. Совместимость с Orion на iOS зависит от версии браузера.

[Поддержка](https://github.com/ApostolElite/orion-video-downloader/issues) · [Исходники](https://github.com/ApostolElite/orion-video-downloader)

## Notes for reviewers

This independent extension detects media in HTML, embedded players and page resource entries. The bundled probe observes page fetch/XHR media responses and player configuration. No remote code is loaded. HTTP and HTTPS host access is needed for embeds and media on separate hosts. The extension assembles a named File and saves it via Web Share or a blob URL. For large files it tries a temporary OPFS writer in an extension iframe, authorized by a one-time ticket. Opening the panel may request media metadata, playlists and previews from the original media hosts. No analytics or developer backend. No DRM decryption.

No login is required. Serve a local HTML page containing a video element with a source such as mountain-trails-s01e03-720p.mp4 and a matching test file via python3 -m http.server 8000. Visit http://127.0.0.1:8000/ and click the floating button. Verify the episode number and use the download action. The attached screenshot uses generated landscape artwork.

Build on Linux with Python 3.11+ from the extracted source directory using python3 scripts/build.py --firefox. No dependency installation, transpilation or minification is required. The script packages the original files into dist/ with fixed timestamps. JetBrains Mono Regular is an unmodified font from JetBrains Mono v2.304 with the SIL OFL in fonts/OFL.txt.

## Проверка обновления на iPhone

1. В Orion включите поддержку расширений Firefox. Отключите старую локальную копию. Через меню расширений и «+» откройте Firefox Add-ons, найдите опубликованную карточку и установите расширение оттуда. Если локальная копия мешает установке, сохраните её ZIP и удалите дубликат.
2. Перезагрузите страницу с видео. Проверьте версию во всплывающем окне расширения, появление кнопки и загрузку видео с понятным именем. Для встроенного плеера проверьте отдельно, что видны все доступные серии.
3. Для следующего выпуска сохраните идентификатор `orion-video-downloader@apostolelite`, повысьте версию в manifest.json и обновите её в popup.html и content.js. После появления нового ZIP в GitHub Releases подтвердите публикацию. Проверьте результат задания отправки и статус версии в My Add-ons.
4. Когда в каталоге станет доступна следующая версия, откройте в Orion меню расширений, нажмите кнопку обновления и сравните версию до и после. Перезагрузите вкладку с видео. Наличие кнопки само по себе не говорит о наличии новой версии.

Такой переход между двумя опубликованными версиями ещё не проверялся на физическом iPhone. Поддержка WebExtensions в Orion предварительная.

[Справка Orion для iOS](https://help.kagi.com/orion/browser-extensions/ios-ipados-extensions.html) · [Обновления Orion](https://help.kagi.com/orion/features/automatic-extension-updates.html) · [Инструкция Mozilla](https://extensionworkshop.com/documentation/publish/submitting-an-add-on/)
