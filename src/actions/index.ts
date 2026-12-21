import {
    applicantLink,
    deleteApplications,
    deleteDraft,
    deleteForm,
    saveDraft,
    submitForm,
    submitFormEdit,
    updateApplication,
    updateApplicationAnswers,
} from "./form";
import { logout } from "./auth";
import { updateUserRole } from "./user";
import { deleteCampaign, submitCampaignEdit } from "./campaign";
import { deleteProfile, submitProfileEdit } from "./profile";
import { deleteNews, submitNewsEdit, updateNewsFlags } from "./news";
import {
    addApplicationsToGroup,
    createGroup,
    deleteGroup,
    removeApplicationsFromGroup,
    submitGroupEdit,
} from "./group";
import { attachSheet, createSheet, disconnectSheet, getSheetState, resolveSheetConflict, syncSheetNow } from "./sheet";
import { deleteRoadmapStep, moveRoadmapStep, submitRoadmapStepEdit, toggleRoadmapProgress } from "./roadmap";

export const server = {
    submitForm: submitForm,
    saveDraft: saveDraft,
    deleteDraft: deleteDraft,
    submitFormEdit: submitFormEdit,
    submitCampaignEdit: submitCampaignEdit,
    submitProfileEdit: submitProfileEdit,
    submitNewsEdit: submitNewsEdit,
    updateNewsFlags: updateNewsFlags,
    createGroup: createGroup,
    submitGroupEdit: submitGroupEdit,
    deleteGroup: deleteGroup,
    addApplicationsToGroup: addApplicationsToGroup,
    removeApplicationsFromGroup: removeApplicationsFromGroup,
    updateUserRole: updateUserRole,
    applicantLink: applicantLink,
    deleteForm: deleteForm,
    updateApplication: updateApplication,
    updateApplicationAnswers: updateApplicationAnswers,
    deleteApplications: deleteApplications,
    deleteCampaign: deleteCampaign,
    deleteProfile: deleteProfile,
    deleteNews: deleteNews,
    getSheetState: getSheetState,
    createSheet: createSheet,
    attachSheet: attachSheet,
    disconnectSheet: disconnectSheet,
    syncSheetNow: syncSheetNow,
    resolveSheetConflict: resolveSheetConflict,
    submitRoadmapStepEdit: submitRoadmapStepEdit,
    deleteRoadmapStep: deleteRoadmapStep,
    moveRoadmapStep: moveRoadmapStep,
    toggleRoadmapProgress: toggleRoadmapProgress,
    logout: logout,
};
