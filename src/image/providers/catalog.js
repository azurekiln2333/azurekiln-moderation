// Frozen catalog of the cloud image moderation providers.
// The settings store validates against it, the admin API sends it to the console form,
// and each adapter reads its stored config by these field names.

export const PROVIDER_IDS = Object.freeze(['aliyun', 'tencent', 'yidun']);

export const DEFAULT_TIMEOUT_MS = 6000;
export const TIMEOUT_MIN_MS = 1000;
export const TIMEOUT_MAX_MS = 15000;

// Categories an adapter may report. Text keyword categories plus three image-only ones.
export const IMAGE_CATEGORIES = Object.freeze([
  'politics', 'pornography', 'vulgar', 'terrorism', 'gambling', 'drugs',
  'prohibited_goods', 'fraud', 'advertising', 'abuse', 'other'
]);

const ID_PATTERN = '^[A-Za-z0-9]{8,64}$';
const SECRET_PATTERN = '^[\\x21-\\x7e]{8,128}$';

function freezeField(field) {
  return Object.freeze({
    required: true,
    secret: false,
    ...field,
    ...(field.options ? { options: Object.freeze(field.options.map(option => Object.freeze([...option]))) } : {})
  });
}

function provider(definition) {
  return Object.freeze({ ...definition, fields: Object.freeze(definition.fields.map(freezeField)) });
}

export const PROVIDERS = Object.freeze({
  aliyun: provider({
    id: 'aliyun',
    label: '阿里云内容安全',
    product: '图片审核增强版 ImageModeration',
    fields: [
      { name: 'accessKeyId', label: 'AccessKey ID', type: 'text', pattern: ID_PATTERN },
      { name: 'accessKeySecret', label: 'AccessKey Secret', type: 'password', secret: true, pattern: SECRET_PATTERN },
      {
        name: 'region', label: '地域', type: 'select', default: 'cn-shanghai', options: [
          ['cn-shanghai', '华东 2（上海）'], ['cn-hangzhou', '华东 1（杭州）'], ['cn-beijing', '华北 2（北京）'],
          ['cn-shenzhen', '华南 1（深圳）'], ['cn-chengdu', '西南 1（成都）']
        ]
      },
      {
        name: 'service', label: '检测服务', type: 'select', default: 'baselineCheck', options: [
          ['baselineCheck', '通用基线检测'], ['baselineCheck_pro', '通用基线检测专业版'],
          ['profilePhotoCheck', '头像图片检测'], ['postImageCheck', '帖子评论图片检测'],
          ['advertisingCheck', '营销素材检测'], ['tonalityImprove', '内容治理检测']
        ]
      }
    ]
  }),
  tencent: provider({
    id: 'tencent',
    label: '腾讯云图片内容安全',
    product: 'IMS ImageModeration 2020-12-29',
    fields: [
      { name: 'secretId', label: 'SecretId', type: 'text', pattern: ID_PATTERN },
      { name: 'secretKey', label: 'SecretKey', type: 'password', secret: true, pattern: SECRET_PATTERN },
      {
        name: 'region', label: '地域', type: 'select', default: 'ap-guangzhou', options: [
          ['ap-guangzhou', '广州'], ['ap-shanghai', '上海'], ['ap-beijing', '北京']
        ]
      },
      { name: 'bizType', label: 'BizType', type: 'text', required: false, default: '', pattern: '^[A-Za-z0-9_-]{0,64}$' }
    ]
  }),
  yidun: provider({
    id: 'yidun',
    label: '网易易盾',
    product: '图片检测 v5',
    fields: [
      { name: 'secretId', label: 'SecretId', type: 'text', pattern: ID_PATTERN },
      { name: 'secretKey', label: 'SecretKey', type: 'password', secret: true, pattern: SECRET_PATTERN },
      { name: 'businessId', label: 'BusinessId', type: 'text', pattern: ID_PATTERN }
    ]
  })
});

/** Returns the catalog entry or null for an unknown id. */
export function providerDefinition(id) {
  return Object.hasOwn(PROVIDERS, id) ? PROVIDERS[id] : null;
}
