/** Character budgets shared by signature formatting and the inspector surface. */
export const inspectionColumns = {
  preview: 60,
  inline: 80,
} as const

export type InspectionLayout = keyof typeof inspectionColumns
