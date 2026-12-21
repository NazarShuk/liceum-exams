export interface RoadmapStepData {
    id: number;
    title: string;
    description: string;
    details: string;
    dateLabel: string;
    hidden: boolean;
}

export interface RoadmapStepView extends RoadmapStepData {
    detailsHtml: string;
}
