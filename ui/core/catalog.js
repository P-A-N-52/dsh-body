/**
 * 内置声明式中文生理系统、躯体空间分区与器官/字段显示目录（纯视图元数据，不影响仿真引擎）。
 * 优先级：模块自带 display 元数据 > 本目录内置映射 > 原始英文 ID 零配置兜底。
 */

export const BODY_SYSTEMS = [
  { id: 'digestion', label: '消化系统', color: '#d97706', order: 1, summary: '进食、饮水、胃排空与肠道吸收' },
  { id: 'fluid', label: '水液与泌尿', color: '#0284c7', order: 2, summary: '全身水分、口渴调节与产尿排尿' },
  { id: 'cardiopulmonary', label: '循环与呼吸', color: '#dc2626', order: 3, summary: '心率血压、血氧与肺通气' },
  { id: 'metabolism', label: '能量与代谢', color: '#16a34a', order: 4, summary: '血糖、糖原、骨骼肌与体成分' },
  { id: 'lipid', label: '脂质代谢', color: '#ca8a04', order: 5, summary: '胆汁、脂肪消化与脂质储存' },
  { id: 'thermo', label: '体温与环境', color: '#ea580c', order: 6, summary: '核心体温、出汗散热、气候与衣层' },
  { id: 'neuro', label: '神经与睡眠', color: '#7c3aed', order: 7, summary: '清醒睡眠、体感汇聚、自主神经与通知' },
  { id: 'endocrine', label: '内分泌调节', color: '#0d9488', order: 8, summary: '垂体、甲状腺、皮质醇、钙磷与节律' },
  { id: 'reproductive', label: '生殖与亲密', color: '#db2777', order: 9, summary: '周期、泌乳、生殖器官与亲密反应' },
  { id: 'custom', label: '自定义 / 异构性状', color: '#6366f1', order: 10, summary: '第三方、实验性或非标扩展模块' },
];

export const BODY_REGIONS = [
  { id: 'head', label: '头脑与感官', shortLabel: '头脑', order: 1, color: '#7c3aed' },
  { id: 'chest', label: '心肺与胸廓', shortLabel: '心肺', order: 2, color: '#dc2626' },
  { id: 'abdomen', label: '胃肠与肝胆', shortLabel: '胃肠', order: 3, color: '#d97706' },
  { id: 'pelvis', label: '泌尿与生殖', shortLabel: '盆腔', order: 4, color: '#db2777' },
  { id: 'limbs_skin', label: '肌骨与体表', shortLabel: '肌表', order: 5, color: '#ea580c' },
  { id: 'whole_body', label: '全身循环代谢', shortLabel: '全身', order: 6, color: '#0284c7' },
  { id: 'custom', label: '外挂异构性状', shortLabel: '异构', order: 7, color: '#6366f1' },
];

const SYSTEM_BY_ID = Object.fromEntries(BODY_SYSTEMS.map((s) => [s.id, s]));
const REGION_BY_ID = Object.fromEntries(BODY_REGIONS.map((r) => [r.id, r]));

export const BUILTIN_ORGAN_CATALOG = {
  // 1. 消化系统
  salivaryGlands: { system: 'digestion', region: 'head', label: '唾液腺', description: '口腔湿润与进食唾液分泌', order: 10 },
  esophagus: { system: 'digestion', region: 'chest', label: '食管', description: '吞咽食团输送与呛咳感受', order: 11 },
  stomach: { system: 'digestion', region: 'abdomen', label: '胃', description: '食物与水分暂存及胃排空', order: 12 },
  stomachGhrelin: { system: 'digestion', region: 'abdomen', label: '胃饥饿素', description: '空腹时长与饥饿素分泌', order: 13 },
  stomachSensory: { system: 'digestion', region: 'abdomen', label: '胃机械感受', description: '胃充盈度与过饱胀感', order: 14 },
  duodenum: { system: 'digestion', region: 'abdomen', label: '十二指肠', description: '排空营养暴露速率', order: 15 },
  smallIntestine: { system: 'digestion', region: 'abdomen', label: '小肠', description: '水分与碳水化合物吸收', order: 16 },
  colon: { system: 'digestion', region: 'abdomen', label: '结肠', description: '水分回收、粪便积累与便意', order: 17 },

  // 2. 水液与泌尿
  bodyFluid: { system: 'fluid', region: 'whole_body', label: '全身水液', description: '体液总水量与缺水赤字', order: 20 },
  hypothalamusAdh: { system: 'fluid', region: 'head', label: '下丘脑 ADH', description: '抗利尿激素相对浓度', order: 21 },
  hypothalamusThirst: { system: 'fluid', region: 'head', label: '下丘脑口渴中枢', description: '渗透压驱动口渴读数', order: 22 },
  kidney: { system: 'fluid', region: 'abdomen', label: '肾脏产尿', description: '每轮尿液生成请求', order: 23 },
  bladder: { system: 'fluid', region: 'pelvis', label: '膀胱', description: '储尿容量与自主/非自主排尿', order: 24 },

  // 3. 循环与呼吸
  heart: { system: 'cardiopulmonary', region: 'chest', label: '心脏', description: '心率、每搏输出量与心输出量', order: 30 },
  blood: { system: 'cardiopulmonary', region: 'whole_body', label: '血液循环', description: '血容量、动脉血压与供氧能力', order: 31 },
  bloodOxygen: { system: 'cardiopulmonary', region: 'chest', label: '血氧', description: '血氧饱和度与氧供需平衡', order: 32 },
  lungsVentilation: { system: 'cardiopulmonary', region: 'chest', label: '肺通气', description: '潮气量、呼吸频率与肺泡氧供', order: 33 },
  lungs: { system: 'cardiopulmonary', region: 'chest', label: '肺部水分散失', description: '经呼吸带走的蒸发水分', order: 34 },

  // 4. 能量与代谢
  bodyComposition: { system: 'metabolism', region: 'whole_body', label: '全身体成分', description: '体重、体脂与去脂质量快照', order: 40 },
  glucose: { system: 'metabolism', region: 'whole_body', label: '血糖隔室', description: '血浆葡萄糖质量与浓度', order: 41 },
  pancreasEndocrine: { system: 'metabolism', region: 'abdomen', label: '胰岛内分泌', description: '胰岛素与胰高血糖素调节', order: 42 },
  liver: { system: 'metabolism', region: 'abdomen', label: '肝脏糖原', description: '肝糖原储备、合成与释放', order: 43 },
  kidneyGluconeogenesis: { system: 'metabolism', region: 'abdomen', label: '肾糖异生', description: '肾脏葡萄糖生成输出', order: 44 },
  kidneyGlucose: { system: 'metabolism', region: 'abdomen', label: '肾脏尿糖排泄', description: '超阈值葡萄糖经尿排出', order: 45 },
  muscleGlucose: { system: 'metabolism', region: 'limbs_skin', label: '骨骼肌摄糖', description: '全身骨骼肌葡萄糖摄取', order: 46 },
  muscleHead: { system: 'metabolism', region: 'head', label: '头颈肌群', description: '头颈部肌糖原与消耗', order: 47 },
  muscleTrunk: { system: 'metabolism', region: 'chest', label: '躯干肌群', description: '躯干肌糖原与消耗', order: 48 },
  muscleLimbs: { system: 'metabolism', region: 'limbs_skin', label: '四肢肌群', description: '四肢肌糖原与消耗', order: 49 },
  physicalActivity: { system: 'metabolism', region: 'limbs_skin', label: '体力活动', description: '运动剩余时长与负荷强度', order: 50 },

  // 5. 脂质代谢
  liverBile: { system: 'lipid', region: 'abdomen', label: '肝脏胆汁', description: '胆汁酸生成供应活性', order: 55 },
  gallbladder: { system: 'lipid', region: 'abdomen', label: '胆囊', description: '胆汁储备与餐后排胆', order: 56 },
  pancreasExocrine: { system: 'lipid', region: 'abdomen', label: '胰腺外分泌', description: '胰脂肪酶分泌活性', order: 57 },
  intestinalLipid: { system: 'lipid', region: 'abdomen', label: '肠道脂质消化', description: '甘油三酯水解与吸收', order: 58 },
  intestinalLymph: { system: 'lipid', region: 'abdomen', label: '肠道淋巴', description: '餐后乳糜微粒转运', order: 59 },
  lipidCirculation: { system: 'lipid', region: 'whole_body', label: '血脂循环', description: '循环甘油三酯与游离脂肪酸', order: 60 },
  adipose: { system: 'lipid', region: 'limbs_skin', label: '脂肪组织', description: '脂肪储存容量与动员', order: 61 },

  // 6. 体温与环境
  climate: { system: 'thermo', region: 'limbs_skin', label: '环境气候', description: '室内外空气温湿度、风速、短波辐射与紫外线快照', order: 65 },
  clothing: { system: 'thermo', region: 'limbs_skin', label: '穿着衣层', description: '当前穿着的保暖衣物列表', order: 66 },
  thermoregulation: { system: 'thermo', region: 'head', label: '体温调节中枢', description: '核心体温、调定点与热平衡', order: 67 },
  skin: { system: 'thermo', region: 'limbs_skin', label: '皮肤出汗与日晒', description: '汗液分泌、电解质读数与室外紫外线暴露代理', order: 68 },

  // 7. 神经与睡眠
  sleep: { system: 'neuro', region: 'head', label: '睡眠系统', description: '清醒/睡眠分期、睡眠债与唤醒', order: 70 },
  interoception: { system: 'neuro', region: 'head', label: '内感受中枢', description: '汇聚全身主观体感读数', order: 71 },
  autonomic: { system: 'neuro', region: 'head', label: '自主神经', description: '交感/副交感张力与惊跳反应', order: 72 },
  reward: { system: 'neuro', region: 'head', label: '奖赏回路', description: '动机驱力、愉悦度与满足感', order: 73 },
  brainNotify: { system: 'neuro', region: 'head', label: '通知决策器', description: '体感阈值、冷却与会话提醒状态', order: 74 },

  // 8. 内分泌调节
  hypothalamusEndocrine: { system: 'endocrine', region: 'head', label: '下丘脑内分泌轴', description: 'TRH / CRH 促激素释放轴', order: 80 },
  pituitary: { system: 'endocrine', region: 'head', label: '垂体', description: 'TSH、ACTH、催乳素与催产素', order: 81 },
  thyroid: { system: 'endocrine', region: 'head', label: '甲状腺', description: '甲状腺素相对水平', order: 82 },
  adrenal: { system: 'endocrine', region: 'abdomen', label: '肾上腺', description: '皮质醇节律与应激输出', order: 83 },
  parathyroid: { system: 'endocrine', region: 'head', label: '甲状旁腺', description: '甲状旁腺激素 PTH 分泌', order: 84 },
  bloodCalcium: { system: 'endocrine', region: 'whole_body', label: '血钙与骨钙', description: '血钙浓度与骨钙储存', order: 85 },
  pineal: { system: 'endocrine', region: 'head', label: '松果体', description: '褪黑素昼夜节律分泌', order: 86 },

  // 9. 生殖与亲密
  breastComposition: { system: 'reproductive', region: 'chest', label: '乳房组织组成', description: '双侧组织体积与腺体占比', order: 90 },
  ovaries: { system: 'reproductive', region: 'pelvis', label: '卵巢周期', description: '月经周期分期与雌孕激素', order: 91 },
  uterus: { system: 'reproductive', region: 'pelvis', label: '子宫', description: '内膜状态、经血与下腹痉挛', order: 92 },
  mammaryGlands: { system: 'reproductive', region: 'chest', label: '乳腺', description: '泌乳状态、乳汁存量与胀奶感', order: 93 },
  testes: { system: 'reproductive', region: 'pelvis', label: '睾丸', description: '睾酮水平与睡眠负债影响', order: 94 },
  epididymis: { system: 'reproductive', region: 'pelvis', label: '附睾', description: '精液储存与排精记录', order: 95 },
  sexualResponse: { system: 'reproductive', region: 'pelvis', label: '亲密反应', description: '唤起度、亲密阶段与余韵', order: 96 },
  sexualDesire: { system: 'reproductive', region: 'head', label: '情景性欲', description: '对话关键词触发的性欲读数', order: 97 },
};

export const BUILTIN_ACTION_LABELS = {
  eat: '进食',
  drink: '喝水',
  urinate: '排尿',
  defecate: '排便',
  exercise: '运动',
  stop_exercise: '停止运动',
  sleep: '入睡',
  wake_up: '醒来',
  set_environment: '调节环境',
  wear_layer: '穿衣',
  remove_layer: '脱衣',
  sex: '亲密互动',
  orgasm: '高潮',
  express_milk: '挤奶',
  breastfeed: '哺乳',
  inject_fluid: '仿真注射',
};

export const BUILTIN_ENUM_LABELS = {
  awake: '清醒',
  light: '浅睡',
  deep: '深睡',
  rem: 'REM 梦境',
  none: '无',
  natural: '自然醒',
  action: '活动唤醒',
  important: '强烈体感唤醒',
  startle: '惊醒',
  speech: '说话唤醒',
  follicular: '卵泡期',
  ovulatory: '排卵期',
  luteal: '黄体期',
  menstrual: '经期',
  baseline: '平静基线',
  rest: '静息',
  excitement: '唤起期',
  plateau: '平台期',
  orgasm: '高潮期',
  refractory: '不应期',
  resolution: '消退期',
  below_threshold: '未达阈值',
  indoor: '室内',
  outdoor_sheltered: '室外遮蔽',
  outdoor_exposed: '室外露天',
  'open-meteo': 'Open-Meteo',
  recorded_snapshot: '录制快照',
  manual: '手动设定',
  simulated: '仿真输入',
};

export const BUILTIN_FIELD_LABELS = {
  // 常见共享字段
  volumeMl: '容积',
  waterVolumeMl: '水量',
  energyKcal: '能量',
  carbohydrateG: '碳水化合物',
  glycogenG: '糖原存量',
  glycogenConsumedG: '本轮肌糖原消耗',
  uptakeG: '本轮摄取量',
  uptakeRequestG: '摄糖需求',
  weightKg: '体重',
  bodyFatPercent: '体脂率',
  fatMassKg: '脂肪质量',
  fatFreeMassKg: '去脂质量',
  // 体温与环境
  coreTemperatureC: '核心体温',
  setpointC: '基础体温调定点',
  feverSetpointOffsetC: '发热偏移量',
  lutealSetpointOffsetC: '黄体期偏移量',
  effectiveSetpointC: '生效调定点',
  heatBalance: '热平衡明细',
  regionalThermal: '分区体感热状态',
  thermalExposure: '冷热暴露记录',
  airTemperatureC: '环境气温',
  relativeHumidityPct: '环境湿度',
  indoor: '室内微环境',
  outdoor: '室外天气快照',
  exposure: '暴露环境',
  bed: '床铺与被褥',
  ac: '空调状态',
  lightLux: '眼位环境照度',
  wornLayerIds: '已穿衣层',
  sweatVolumeMl: '本轮出汗量',
  sweatRequestMl: '出汗需求',
  uvExposureIndex: '有效紫外线暴露',
  uvExposureLoad: '紫外线累积暴露代理',
  // 循环呼吸
  heartRatePerMin: '心率',
  strokeVolumeMl: '每搏输出量',
  cardiacOutputMlMin: '心输出量',
  maxCardiacOutputMlMin: '最大心输出量',
  bloodVolumeMl: '血容量',
  systolicMmHg: '收缩压',
  diastolicMmHg: '舒张压',
  oxygenDeliveryMlMin: '供氧速率',
  maxOxygenDeliveryMlPerMin: '最大供氧能力',
  gfrMlMin: '肾小球滤过率',
  spo2Percent: '血氧饱和度',
  oxygenConsumptionMlMin: '耗氧速率',
  oxygenSupplyMlMin: '供氧速率',
  oxygenDeficit: '缺氧度',
  tidalVolumeMl: '潮气量',
  respiratoryRatePerMin: '呼吸频率',
  ventilationMlMin: '每分通气量',
  alveolarO2MlMin: '肺泡氧通量',
  alveolarO2CapacityMlMin: '肺泡供氧上限',
  respiratoryWaterLossMl: '呼吸散水',
  respiratoryWaterLossRequestMl: '呼吸散水需求',
  // 消化与泌尿
  salivaRateMlPerMin: '唾液流速',
  mealStimulusMin: '进食刺激余时',
  mouthMoistureMm: '口腔湿润度',
  bolusVolumeMl: '食团体积',
  transitMin: '通过耗时',
  chokingMm: '呛咳感',
  intakeQueue: '待吞咽队列',
  solidVolumeMl: '固体体积',
  solidEnergyKcal: '固体能量',
  solidCarbohydrateG: '固体碳水',
  emptiedMl: '本轮排空体积',
  emptiedKcal: '本轮排空能量',
  emptiedWaterMl: '本轮排空水量',
  emptiedCarbohydrateG: '本轮排空碳水',
  deliveredWaterMl: '已送达水量',
  lastIntakeAt: '上次摄入时刻',
  mealQueue: '进食队列',
  relativeConcentration: '相对浓度',
  minutesSinceEnergyIntake: '距上次进食',
  mechanical: '机械扩张度',
  overfullnessMm: '过饱胀感',
  nutrientExposure: '营养暴露速率',
  absorbedWaterMl: '本轮吸水',
  absorbedCarbohydrateG: '本轮吸糖',
  residueWaterMl: '残留水量',
  stoolG: '粪便存量',
  defecatedG: '本轮排便',
  reclaimedWaterMl: '回收水量',
  waterDeficit: '缺水比例',
  urineProductionRequestMl: '产尿速率',
  voidedMl: '本轮排尿',
  voluntaryVoidedMl: '自主排尿',
  involuntaryVoidedMl: '非自主漏尿',
  // 血糖与代谢
  glucoseMassG: '血糖总质量',
  concentrationMgDl: '血糖浓度',
  concentrationBasis: '浓度换算基准',
  disposedGlucoseG: '已消耗糖量',
  excessMassG: '超阈值余糖',
  insulinPmolL: '胰岛素',
  glucagonRelative: '胰高血糖素',
  storageG: '本轮入库糖原',
  storageRequestG: '糖原合成需求',
  glycogenCapacityG: '糖原上限',
  outputG: '糖原输出',
  glucoseOutputG: '肾糖异生输出',
  excretionRequestG: '尿糖排泄需求',
  excretedGlucoseG: '本轮排泄尿糖',
  remainingExerciseMin: '运动剩余时长',
  intensity: '运动强度',
  // 脂质代谢（选配脂质链）
  solidFatG: '固体脂肪',
  nonSolidFatG: '液态脂肪',
  emptiedFatG: '本轮排空脂肪',
  explicitFatIntakeG: '明确脂质摄入',
  estimatedFatIntakeG: '估算脂质摄入',
  unknownFatIntakeSlices: '未知脂质份数',
  supplyActivityU: '胆汁供应活性',
  activityAtSimSeconds: '活性更新时刻',
  stockActivityU: '胆囊胆汁库存',
  storedActivityU: '本轮入囊胆汁',
  releasedActivityU: '本轮排出胆汁',
  ductDeliveredActivityU: '胆管送达活性',
  lipaseActivityU: '胰脂肪酶活性',
  lumenTgG: '肠腔甘油三酯',
  hydrolyzedG: '累计水解脂肪',
  residueTotalG: '累计未吸收脂质',
  hydrolyzedThisRoundG: '本轮水解脂肪',
  absorbedG: '本轮吸收脂肪',
  residueG: '本轮残余脂肪',
  tgInTransitG: '淋巴转运甘油三酯',
  returnedTgG: '本轮入血脂质',
  mealTgG: '餐后血甘油三酯',
  nefaEquivalentG: '游离脂肪酸等效量',
  storedThisRoundG: '本轮脂肪入库',
  mealTgUptakeG: '餐后脂质摄取',
  nefaUptakeG: '游离脂肪酸摄取',
  tissueUptakeTotalG: '组织总脂质摄取',
  storedTgG: '脂肪库储量',
  capacityG: '储存容量上限',
  insulinRelative: '胰岛素相对水平',
  storageFraction: '储脂占比',
  mobilizedG: '本轮脂肪动员',
  // 睡眠与神经
  sleeping: '是否睡眠中',
  sleepPressureMm: '睡眠驱动压',
  sleepOnsetDriveMm: '入睡驱动',
  sleepDurationMin: '已睡时长',
  sleepStage: '睡眠分期',
  sleepInertiaMm: '醒后困顿惯性',
  wakeEvent: '最近唤醒原因',
  sympatheticMm: '交感神经活性',
  parasympatheticMm: '副交感神经活性',
  startleActive: '惊跳状态',
  wantingMm: '动机驱力',
  hedonicMm: '即刻愉悦度',
  satietyMm: '奖赏满足度',
  lastSessionId: '最近会话 ID',
  sessions: '会话提醒水位',
  oralThirstReliefFraction: '口腔解渴折减比',
  thirstProjectionAtSimulatedSeconds: '口渴预测锚点',
  osmoticComponentMm: '渗透口渴分量',
  volumeComponentMm: '容量口渴分量',
  volumeThirstMm: '容量性口渴',
  osmoticThirstMm: '渗透性口渴',
  volumeThirstMarked: '容量性口渴标记',
  oralThirstReliefMm: '快速解渴幅度',
  oralThirstReliefActive: '快速解渴生效',
  // 内感受主观体感
  hunger: '饥饿感',
  fullness: '饱腹感',
  thirst: '口渴感',
  urinaryUrgency: '尿意',
  bowelUrgencyMm: '便意',
  discomfort: '综合不适',
  sleepinessMm: '困倦感',
  stressMm: '压力紧张',
  acuteStressMm: '急性应激反应',
  slowStressMm: '慢应激负荷',
  painMm: '疼痛不适',
  muscleFatigueMm: '肌肉疲乏',
  muscleFatigueAcuteMm: '急性肌疲乏(内部)',
  heatMm: '闷热感',
  coldMm: '寒冷感',
  dryMouthMm: '口干感',
  dyspneaMm: '气短 / 憋闷',
  palpitationMm: '心悸感',
  sweatDampMm: '出汗潮湿感',
  hypoglycemiaMm: '低血糖发虚',
  hypocalcemiaMm: '低血钙发麻',
  hypercalcemiaMm: '高血钙倦怠',
  uterineCrampMm: '下腹痉挛',
  mammaryFullnessMm: '胀奶感',
  hedonicCalmMm: '舒畅惬意',
  sexualArousalMm: '亲密唤起',
  libidoMm: '亲密欲望',
  // 内分泌与生殖
  trhRelative: 'TRH 促甲状腺释素',
  crhRelative: 'CRH 促皮质释素',
  carElapsedMin: '晨起皮质醇计时',
  cortisolNmolL: '皮质醇',
  melatoninRelative: '褪黑素',
  circadianPhaseShiftMin: '昼夜相位偏移',
  prolactinNgMl: '催乳素',
  oxytocinPgMl: '催产素',
  acthPgMl: '促肾上腺皮质激素',
  tshRelative: '促甲状腺激素',
  thyroxineRelative: '甲状腺素',
  pthPgMl: '甲状旁腺激素',
  mgDl: '血钙浓度',
  boneStoreG: '骨钙储备',
  bilateralTissueVolumeMl: '双侧组织体积',
  fibroglandularVolumePct: '纤维腺体占比',
  fibroglandularVolumeMl: '纤维腺体体积',
  fatVolumeMl: '脂肪组织体积',
  cycleDay: '周期第几天',
  cycleLengthDays: '周期长度',
  phase: '阶段',
  estradiolPmolL: '雌二醇',
  progesteroneNmolL: '孕酮',
  lhIuL: '黄体生成素 LH',
  fshIuL: '卵泡刺激素 FSH',
  cycleSuppression: '周期抑制程度',
  highProlactinDays: '高催乳素天数',
  follicularActivityRelative: '卵泡活性',
  lutealActivityRelative: '黄体活性',
  pituitarySensitivityRelative: '垂体敏感性',
  lutealAgeDays: '黄体期天数',
  endometriumRelative: '子宫内膜相对厚度',
  crampMm: '子宫痉挛感',
  bleedingRequestMl: '经血渗出需求',
  bleedingMl: '本轮经血量',
  contractionMm: '子宫收缩感',
  pelvicCongestionMm: '盆腔充血感',
  lactating: '泌乳中',
  galactorrhea: '溢乳状态',
  inductionProgress: '泌乳诱导进度',
  storedMilkMl: '储奶量',
  ejectedMilkMl: '本轮喷乳量',
  stimulationMin: '累计刺激时长',
  pendingEjections: '待喷乳反射数',
  milkRequestMl: '产奶水分需求',
  milkMl: '本轮产奶量',
  lactoseRequestG: '乳糖合成需求',
  lactoseG: '乳糖合成量',
  fullnessMm: '胀满感',
  testosteroneRelative: '睾酮水平',
  sleepDebtDays: '睡眠负债天数',
  spermStorageMl: '精液存量',
  ejaculatedMl: '本轮排精量',
  arousalMm: '生理唤起',
  remainingSexMin: '亲密剩余时长',
  sexIntensity: '亲密强度',
  lastOrgasmAtSimMin: '上次高潮时刻',
  afterglowMm: '余韵',
  lastAttemptedOrgasmAtSimMin: '上次尝试高潮时刻',
  lastOrgasmBlockReason: '高潮受阻原因',
  cueDesireMm: '情景欲望',
  // 非人实验性状常见字段
  fatigueMm: '性状疲劳度',
  baselineC: '基准体温',
  wingAcheMm: '翼肌酸胀',
  stamina: '耐力值',
  reserve: '源池存量',
  spread: '展开状态',
};

export const PRIMARY_INTEROCEPTION_FIELDS = new Set([
  'hunger',
  'fullness',
  'thirst',
  'urinaryUrgency',
  'bowelUrgencyMm',
  'sleepinessMm',
  'muscleFatigueMm',
  'stressMm',
  'heatMm',
  'coldMm',
  'dryMouthMm',
  'dyspneaMm',
  'palpitationMm',
  'sweatDampMm',
  'discomfort',
  'hypoglycemiaMm',
  'hypocalcemiaMm',
  'hypercalcemiaMm',
  'uterineCrampMm',
  'mammaryFullnessMm',
  'sexualArousalMm',
  'libidoMm',
  'hedonicCalmMm',
]);

/**
 * 声明式生命体征卡片定义（附工程静息基线，严格不冒充临床阈值）。
 * 仅当当前身体确实挂载了对应器官和字段时才会自动显示。
 */
const LEGACY_TEMPLATE_LAYERS = {
  cotton_tshirt_raccuglia2018: 'tshirt',
  polyester_sport_shirt_raccuglia2018: 'tshirt',
  blend_tshirt_uncalibrated: 'tshirt',
  jacket_design: 'jacket',
};

export function countWornClothingItems(clothing) {
  if (!clothing || typeof clothing !== 'object') return null;
  const wardrobe = clothing.wardrobe;
  const layers = clothing.wornLayerIds;
  if (!wardrobe && !Array.isArray(layers)) return null;
  const coveredLayers = new Set();
  let count = 0;
  if (wardrobe && typeof wardrobe === 'object' && !Array.isArray(wardrobe)) {
    for (const item of Object.values(wardrobe)) {
      if (!item || item.location !== 'worn') continue;
      count += 1;
      const mapped = LEGACY_TEMPLATE_LAYERS[item.templateId];
      if (mapped) coveredLayers.add(mapped);
    }
  }
  if (Array.isArray(layers)) {
    for (const layerId of new Set(layers)) {
      if (!coveredLayers.has(layerId)) count += 1;
    }
  }
  return count;
}

export const VITAL_CARD_SPECS = [
  {
    id: 'vital-sleep',
    label: '清醒与睡眠',
    partId: 'sleep',
    fieldName: 'sleeping',
    format(state) {
      const s = state?.parts?.sleep;
      if (!s) return null;
      const stage = BUILTIN_ENUM_LABELS[s.sleepStage] ?? s.sleepStage ?? '';
      return {
        primary: s.sleeping ? '睡眠中' : '清醒',
        unit: stage && stage !== '清醒' ? stage : '',
        sub: s.sleeping ? `已睡 ${Math.round(s.sleepDurationMin ?? 0)} 分钟` : `困倦 ${Number(state?.parts?.interoception?.sleepinessMm ?? 0).toFixed(0)} mm`,
        baselineLabel: '静息态: 清醒',
        tone: s.sleeping ? 'accent' : 'ok',
        chartField: 'sleepPressureMm',
      };
    },
  },
  {
    id: 'vital-temp',
    label: '核心体温',
    partId: 'thermoregulation',
    fieldName: 'coreTemperatureC',
    unit: '°C',
    precision: 2,
    baselineOf(state) {
      const sp = state?.parts?.thermoregulation?.effectiveSetpointC ?? state?.parts?.thermoregulation?.setpointC ?? 37.0;
      return typeof sp === 'number' && Number.isFinite(sp) ? sp : 37.0;
    },
    subOf(state) {
      const sp = state?.parts?.thermoregulation?.effectiveSetpointC;
      return typeof sp === 'number' ? `工程基线 ${sp.toFixed(1)} °C` : '';
    },
  },
  {
    id: 'vital-heart',
    label: '心率',
    partId: 'heart',
    fieldName: 'heartRatePerMin',
    unit: '次/分',
    precision: 0,
    baselineOf: () => 70,
    subOf(state) {
      const b = state?.parts?.blood;
      if (typeof b?.systolicMmHg === 'number' && typeof b?.diastolicMmHg === 'number') {
        return `血压 ${Math.round(b.systolicMmHg)}/${Math.round(b.diastolicMmHg)} mmHg`;
      }
      return '工程静息基线 70';
    },
  },
  {
    id: 'vital-glucose',
    label: '血糖浓度',
    partId: 'glucose',
    fieldName: 'concentrationMgDl',
    unit: 'mg/dL',
    precision: 1,
    baselineOf: () => 90,
    subOf(state) {
      const g = state?.parts?.liver?.glycogenG;
      return typeof g === 'number' ? `基线 90 · 肝糖原 ${g.toFixed(0)} g` : '工程空腹基线 90';
    },
  },
  {
    id: 'vital-spo2',
    label: '血氧饱和度',
    partId: 'bloodOxygen',
    fieldName: 'spo2Percent',
    unit: '%',
    precision: 1,
    baselineOf: () => 98,
    subOf(state) {
      const rr = state?.parts?.lungsVentilation?.respiratoryRatePerMin;
      return typeof rr === 'number' ? `呼吸 ${rr.toFixed(1)} 次/分` : '';
    },
  },
  {
    id: 'vital-stomach',
    label: '胃内容量',
    partId: 'stomach',
    fieldName: 'volumeMl',
    unit: 'mL',
    precision: 0,
    subOf(state) {
      const kcal = state?.parts?.stomach?.energyKcal;
      return typeof kcal === 'number' ? `含能量 ${kcal.toFixed(0)} kcal` : '';
    },
  },
  {
    id: 'vital-fluid',
    label: '体液水量',
    partId: 'bodyFluid',
    fieldName: 'waterVolumeMl',
    unit: 'mL',
    precision: 0,
    subOf(state) {
      const bl = state?.parts?.bladder?.volumeMl;
      return typeof bl === 'number' ? `膀胱储尿 ${bl.toFixed(0)} mL` : '';
    },
  },
  {
    id: 'vital-climate',
    label: '环境气候',
    partId: 'climate',
    fieldName: 'airTemperatureC',
    unit: '°C',
    precision: 1,
    subOf(state) {
      const climate = state?.parts?.climate;
      const rh = climate?.relativeHumidityPct;
      const garmentCount = countWornClothingItems(state?.parts?.clothing);
      const bits = [];
      if (typeof rh === 'number') bits.push(`湿度 ${Math.round(rh)}%`);
      if (garmentCount !== null) bits.push(`衣层 ${garmentCount}`);
      const outdoor = climate?.outdoor;
      if (outdoor && typeof outdoor === 'object' && typeof outdoor.temperature2mC === 'number' && Number.isFinite(outdoor.temperature2mC)) {
        const outParts = [`室外 ${outdoor.temperature2mC.toFixed(1)}°C`];
        if (typeof outdoor.relativeHumidity2mPct === 'number' && Number.isFinite(outdoor.relativeHumidity2mPct)) {
          outParts.push(`${Math.round(outdoor.relativeHumidity2mPct)}%`);
        }
        if (typeof outdoor.windSpeed10mMs === 'number' && Number.isFinite(outdoor.windSpeed10mMs)) {
          outParts.push(`风 ${outdoor.windSpeed10mMs.toFixed(1)} m/s`);
        }
        if (typeof outdoor.uvIndex === 'number' && Number.isFinite(outdoor.uvIndex)) {
          outParts.push(`UV ${outdoor.uvIndex.toFixed(1)}`);
        }
        if (outdoor.stale === true) outParts.push('已过期');
        bits.push(outParts.join(' · '));
      }
      return bits.join(' · ');
    },
  },
];

export function getSystemInfo(systemId) {
  return SYSTEM_BY_ID[systemId] ?? SYSTEM_BY_ID.custom;
}

export function getRegionInfo(regionId) {
  return REGION_BY_ID[regionId] ?? REGION_BY_ID.custom;
}

/**
 * 推断字段语义角色，避免库存、瞬时通量与内部时间戳/调试字典平铺混排。
 */
export function inferFieldRole(partId, fieldName, decl) {
  const explicit = decl?.display?.role;
  if (explicit === 'stock' || explicit === 'flux' || explicit === 'signal' || explicit === 'meta') {
    return explicit;
  }
  if (partId === 'brainNotify') return 'meta';
  if (/(?:At$|AtSim|Sessions?$|SessionId$|Queue$|Basis$|Fraction$|Slices?$|BlockReason$|WakeEvent$)/i.test(fieldName)) {
    return 'meta';
  }
  if (decl?.unit === 'mm') return 'signal';
  if (/(?:^(?:emptied|delivered|absorbed|consumed|voided|ejected|reclaimed|mobilized|excreted|uptake|loss|rate)|Request|Emptied|Absorbed|Consumed|Voided|Output|PerMin|ThisRound|Delivered|Defecated|Ejected|Reclaimed|Mobilized|Exposure|Loss|Uptake|Excreted|Rate(?=[A-Z]|$))/.test(fieldName)) {
    return 'flux';
  }
  return 'stock';
}

export function resolveOrganDisplay(mod) {
  const id = typeof mod === 'string' ? mod : mod?.id;
  const builtin = BUILTIN_ORGAN_CATALOG[id] ?? null;
  const modDisplay = typeof mod === 'object' && mod ? mod.display : null;

  const customGroup = typeof modDisplay?.group === 'string' && modDisplay.group.trim()
    ? modDisplay.group.trim()
    : null;
  const systemId = builtin?.system ?? 'custom';
  const systemInfo = getSystemInfo(systemId);
  const regionId = (typeof modDisplay?.region === 'string' && REGION_BY_ID[modDisplay.region])
    ? modDisplay.region
    : (builtin?.region ?? 'custom');
  const regionInfo = getRegionInfo(regionId);

  return {
    id,
    label: (typeof modDisplay?.label === 'string' && modDisplay.label.trim())
      || builtin?.label
      || id,
    description: (typeof modDisplay?.description === 'string' && modDisplay.description.trim())
      || builtin?.description
      || '',
    systemId,
    systemLabel: customGroup || systemInfo.label,
    systemColor: systemInfo.color,
    regionId,
    regionLabel: regionInfo.label,
    order: typeof modDisplay?.order === 'number'
      ? modDisplay.order
      : (builtin?.order ?? 900),
    isBuiltin: builtin !== null,
  };
}

export function resolveFieldLabel(fieldName, fieldDisplay) {
  if (typeof fieldDisplay?.label === 'string' && fieldDisplay.label.trim()) {
    return fieldDisplay.label.trim();
  }
  return BUILTIN_FIELD_LABELS[fieldName] ?? fieldName;
}

export function formatActionLabel(actionType) {
  const zh = BUILTIN_ACTION_LABELS[actionType];
  return zh ? `${zh} (${actionType})` : actionType;
}

export function formatEnumValue(value) {
  if (typeof value !== 'string') return null;
  return BUILTIN_ENUM_LABELS[value] ?? null;
}
