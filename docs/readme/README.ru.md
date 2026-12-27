<p align="center">
  <img src="https://raw.githubusercontent.com/tag-ontology/obsidian-tag-ontology/main/assets/icon.png" alt="Tag Ontology" width="128" height="128">
</p>

# Tag Ontology

[![Obsidian](https://img.shields.io/github/v/release/tag-ontology/obsidian-tag-ontology?label=Obsidian&color=7C3AED)](https://community.obsidian.md/plugins/tag-ontology)
[![Obsidian downloads](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&query=%24%5B%22tag-ontology%22%5D.downloads&label=Obsidian%20downloads&color=7C3AED)](https://community.obsidian.md/plugins/tag-ontology)
[![Stars](https://img.shields.io/github/stars/tag-ontology/obsidian-tag-ontology?style=flat&label=Stars&color=E3B341)](https://github.com/tag-ontology/obsidian-tag-ontology)
[![CI](https://img.shields.io/github/actions/workflow/status/tag-ontology/obsidian-tag-ontology/release.yml?label=CI)](https://github.com/tag-ontology/obsidian-tag-ontology/actions/workflows/release.yml)
[![docs](https://img.shields.io/badge/docs-tag--ontology-8B5CF6)](https://tag-ontology.github.io/docs/obsidian/installation/)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue)](../../LICENSE)

[English](../../README.md) | [한국어](README.ko.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português (Brasil)](README.pt-BR.md) | **Русский** | [Italiano](README.it.md)

**Связывайте теги так же, как связываете заметки — на компьютере и на мобильных устройствах.**

## Зачем нужен Tag Ontology?

Вместо нарезки на чанки или переписывания заметок Tag Ontology индексирует только **карту** — концептуальные теги, синонимы, описания и иерархию `broader` / `related` — в обычном JSON-словаре (`tow/tag-dictionary.json`), не затрагивая ваши Markdown-файлы. Как предметный указатель в учебнике, эта карта помогает **вам** наглядно организовывать и исследовать хранилище, а **ИИ-агентам** — детерминированно перемещаться по тому же самому словарю. Подробнее в документе [Философия](https://github.com/tag-ontology/tag-ontology/blob/main/docs/philosophy.md) (на англ.).

## Роль в экосистеме

Этот плагин является **клиентом Obsidian** в экосистеме Tag Ontology: он даёт вам визуальное редактирование словаря и шесть интерактивных режимов графа прямо внутри хранилища на **ПК и мобильных устройствах (iOS / Android)**.

| Репозиторий | Роль |
| --- | --- |
| [`tag-ontology`](https://github.com/tag-ontology/tag-ontology) | Общая базовая библиотека, CLI и браузерный движок графов `@tag-ontology/ui` |
| **[`obsidian-tag-ontology`](https://github.com/tag-ontology/obsidian-tag-ontology)** *(этот репозиторий)* | **Плагин Obsidian (ПК и мобильные устройства) для управления тегами и интерактивных графов** |
| [`vscode-tag-ontology`](https://github.com/tag-ontology/vscode-tag-ontology) | Расширение для VS Code / Open VSX для проектной документации и подключённых хранилищ Obsidian |
| [`tag-ontology-wiki`](https://github.com/tag-ontology/tag-ontology-wiki) | Навыки агентов TOW для Claude Code, Codex и Google Antigravity |

![Демонстрация Tag Ontology](https://raw.githubusercontent.com/tag-ontology/obsidian-tag-ontology/main/assets/1.0.0/demo.webp)

## Основные возможности

- **Независимые режимы 2D, Дерево, Ментальная карта, 3D и Проводник:** Шесть интерактивных режимов на одной вкладке на базе [`@tag-ontology/ui`](https://www.npmjs.com/package/@tag-ontology/ui) — сворачивайте и разворачивайте ветви тегов, подсчитывайте заметки во всех дочерних тегах, фокусируйтесь на выбранном теге и открывайте вкладку для сравнения по правому клику.
- **ПК и мобильные устройства (iOS / Android):** Работает «из коробки» независимо от стандартного графа Obsidian — с сенсорным панорамированием, масштабированием щипком, контекстным меню по долгому нажатию и адаптивным интерфейсом. На ПК можно дополнительно включить **Интеграция со встроенным графом Obsidian**.
- **Визуальная боковая панель словаря и проверка:** Добавляйте, редактируйте, переименовывайте и удаляйте теги (с родителями, дочерними и связанными тегами, алиасами и фасетами), не меняя заметки, если вы сами не решите обновить и их. Функция **Проверить словарь** находит незарегистрированные, неиспользуемые, неканонические и дублирующиеся теги.
- **Общие настройки графа и цвета по глубине:** Единая панель настроек с тремя разделами (**Фильтры**, **Отображение**, **Силы** со сбросом `↺` в заголовке каждого раздела) для 2D, деревьев и 3D, а также настраиваемые палитры глубины и сохранённые пресеты.
- **11 языков и локальная приватность:** Мгновенное переключение интерфейса на 11 языков; никаких сетевых запросов, никакой телеметрии, а ваши Markdown-заметки меняются только по вашему запросу.

## Быстрый старт

1. Откройте **Настройки → Сторонние плагины → Обзор**, найдите **Tag Ontology**, установите и включите его (или установите со [страницы каталога](https://community.obsidian.md/plugins/tag-ontology)).
2. Нажмите значок **Открыть Tag Ontology** на боковой ленте (или выполните команду **Tag Ontology: Открыть граф**), чтобы открыть независимый граф и боковой словарь.
3. Нажмите **`+`** на боковой панели для добавления первых тегов — или откройте [`examples/sample-vault`](../../examples/sample-vault), чтобы опробовать готовую онтологию из 12 тегов.

## Документация

| Руководство | Содержание |
| --- | --- |
| [Руководство пользователя и функции (англ.)](../usage.md) | Боковая панель, все 6 режимов графа, общая панель настроек, команды, настройки плагина и словарь |
| [Установка и обновление (англ.)](../installation.md) | Каталог плагинов сообщества, бета-версии через BRAT, ручная установка и решение проблем |
| [Руководство разработчика (англ.)](../development.md) | Сборка, тесты, развёртывание в локальное хранилище, эмуляция мобильных устройств и архитектура |
| [Философия (англ.)](https://github.com/tag-ontology/tag-ontology/blob/main/docs/philosophy.md) | Ключевой принцип «Один указатель, по которому люди и ИИ находят нужную книгу, а не обрывок текста» |
| [Спецификация CLI и словаря (англ.)](https://github.com/tag-ontology/tag-ontology/blob/main/docs/cli.md) | Полная JSON-схема, правила валидации и справочник по CLI `tag-ontology` |

## Поддержка и лицензия

- **Ошибки и идеи:** [GitHub Issues](https://github.com/tag-ontology/obsidian-tag-ontology/issues) · [Участие в разработке](../../CONTRIBUTING.md)
- **Поддержка:** Tag Ontology — бесплатный проект с открытым исходным кодом. Если он экономит вам время, вы можете [угостить меня кофе](https://buymeacoffee.com/namhyunko).
- **Лицензия:** [Apache License 2.0](../../LICENSE) — Copyright (c) 2026 NamhyeonKo.
