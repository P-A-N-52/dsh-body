# 免疫系统

> **legacy evidence only, not simulation.** 本目录只保留证据与索引，不承载仿真；仿真脚本在 `organs/human-organs/`。

身体预设可为全身和局部组织设置免疫档位。同一部位在多个系统里沿用同一档位。五级是项目的参数约定。[全身与局部免疫等级](../../docs/virtual-body.md#全身与局部免疫等级)

当前仿真入口只有 `organs/human-organs/immune/fever-drive.ts` 的最小炎症发热驱动（`feverDrive`，显式 `set_inflammation` 动作，三份主清单与选配脂质清单加载），不是完整免疫模型；证据笔记在 `organs/human-organs/immune/references/notes/`（5 篇），登记于 `organs/human-organs/references/source-index.csv`。

接入局部炎症或过敏反应时，先查可观察的指标。记录研究中的部位、红肿范围、出现与回落的时间，以及个体差异，以便判断哪些量适合进入部位状态。
