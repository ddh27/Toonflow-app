// 企业发行包在服务端构建时固定版本策略，业务模块通过宿主提供的基座读取同一个值。
export const enterpriseEdition = process.env.TOONFLOW_EDITION === "enterprise";
