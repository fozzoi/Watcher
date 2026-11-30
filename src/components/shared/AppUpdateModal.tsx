import React, { useState } from 'react';
import { 
  View, Text, Modal, Pressable, ScrollView, TouchableOpacity, 
  StyleSheet, Dimensions 
} from 'react-native';
import { LoadingIndicator } from './LoadingIndicator';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { UpdateCheckResult, downloadAndInstallApk } from '../../updater';
import { ThemedDialog } from './ThemedDialog';
import { useAppTheme, shadows, getActiveGlowShadow } from '../../theme';

interface AppUpdateModalProps {
  visible: boolean;
  onClose: () => void;
  updateResult: UpdateCheckResult | null;
}

const { width } = Dimensions.get('window');

const AppUpdateModal = ({ visible, onClose, updateResult }: AppUpdateModalProps) => {
  const { colors } = useAppTheme();
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (!updateResult) return null;

  const handleStartUpdate = async () => {
    if (!updateResult.apkUrl) {
      setErrorMessage("This release does not contain an APK asset yet.");
      return;
    }

    setDownloading(true);
    setDownloadProgress(0);

    try {
      await downloadAndInstallApk(updateResult.apkUrl, (progress) => {
        setDownloadProgress(progress);
      });
      onClose();
    } catch (error: any) {
      setErrorMessage(error.message || "Failed to download update APK.");
    } finally {
      setDownloading(false);
    }
  };

  const formattedSize = updateResult.apkSize 
    ? ` (${(updateResult.apkSize / (1024 * 1024)).toFixed(1)} MB)`
    : '';

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      animationType="fade"
      onRequestClose={() => { if (!downloading) onClose(); }}
    >
      <View style={[styles.modalOverlay, { backgroundColor: colors.overlay }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => { if (!downloading) onClose(); }} />
        <View style={[styles.modalCard, { backgroundColor: colors.surfaceContainer }]}>
          <View style={[styles.modalIconContainer, { backgroundColor: colors.badgeBg }]}>
            <MaterialCommunityIcons name="update" size={32} color={colors.primary} />
          </View>

          <Text style={[styles.modalTitle, { color: colors.text }]}>{updateResult.releaseName || 'New Update Available!'}</Text>
          <Text style={[styles.modalVersionTag, { color: colors.primary }]}>Version {updateResult.latestVersion}{formattedSize}</Text>

          {updateResult.releaseNotes ? (
            <ScrollView style={[styles.modalNotesScroll, { backgroundColor: colors.surfaceContainerLow }]} showsVerticalScrollIndicator={false}>
              <Text style={[styles.modalNotesHeader, { color: colors.text }]}>What's New:</Text>
              <Text style={[styles.modalNotesText, { color: colors.textSecondary }]}>{updateResult.releaseNotes}</Text>
            </ScrollView>
          ) : (
            <Text style={[styles.modalSubtitle, { color: colors.textSecondary }]}>
              A new version of Watcher is ready to download and install with new features, performance improvements, and bug fixes.
            </Text>
          )}

          {downloading && (
            <View style={styles.progressContainer}>
              <View style={[styles.progressBarBg, { backgroundColor: colors.surfaceContainerHigh }]}>
                <View style={[styles.progressBarFill, { width: `${Math.round(downloadProgress * 100)}%`, backgroundColor: colors.primary }]} />
              </View>
              <Text style={[styles.progressText, { color: colors.textSecondary }]}>
                {downloadProgress >= 1 ? 'Launching Android Installer...' : `Downloading APK... ${Math.round(downloadProgress * 100)}%`}
              </Text>
            </View>
          )}

          <View style={styles.modalBtnRow}>
            {!downloading && (
              <TouchableOpacity 
                activeOpacity={0.8} 
                onPress={onClose} 
                style={[styles.modalCancelBtn, { backgroundColor: colors.surfaceContainerHigh }]}
              >
                <Text style={[styles.modalCancelText, { color: colors.text }]}>Later</Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity 
              activeOpacity={0.8} 
              disabled={downloading}
              onPress={handleStartUpdate} 
              style={[styles.modalConfirmBtn, { backgroundColor: colors.primary }, getActiveGlowShadow(colors.primary), downloading && { opacity: 0.7 }]}
            >
              {downloading ? (
                <LoadingIndicator size="small" color={colors.onPrimary} />
              ) : (
                <Text style={[styles.modalConfirmText, { color: colors.onPrimary }]}>Download &amp; Install</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>

      <ThemedDialog
        visible={!!errorMessage}
        title="Update Notice"
        message={errorMessage || ''}
        type="warning"
        buttons={[{ text: 'OK', style: 'primary', onPress: () => setErrorMessage(null) }]}
        onClose={() => setErrorMessage(null)}
      />
    </Modal>
  );
};

export default AppUpdateModal;

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.8)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxWidth: Math.min(width - 40, 380),
    backgroundColor: '#1C1C1E',
    borderRadius: 28,
    padding: 24,
    alignItems: 'center',
    ...shadows.xl,
  },
  modalIconContainer: {
    width: 62,
    height: 62,
    borderRadius: 31,
    backgroundColor: 'rgba(229, 9, 20, 0.14)',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 16,
  },
  modalTitle: {
    fontSize: 18.5,
    fontWeight: '800',
    color: '#FFFFFF',
    textAlign: 'center',
    marginBottom: 4,
    letterSpacing: -0.2,
  },
  modalVersionTag: {
    fontSize: 13,
    color: '#E50914',
    fontWeight: '600',
    marginBottom: 14,
  },
  modalSubtitle: {
    fontSize: 13,
    color: '#A0A0A0',
    textAlign: 'center',
    lineHeight: 19,
    marginBottom: 20,
    fontWeight: '400',
  },
  modalNotesScroll: {
    maxHeight: 140,
    width: '100%',
    backgroundColor: '#121212',
    borderRadius: 14,
    padding: 13,
    marginBottom: 18,
    ...shadows.sm,
  },
  modalNotesHeader: {
    fontSize: 12,
    color: '#FFFFFF',
    fontWeight: '500',
    marginBottom: 6,
  },
  modalNotesText: {
    fontSize: 12,
    color: '#BBBBBB',
    lineHeight: 18,
    fontWeight: '400',
  },
  progressContainer: {
    width: '100%',
    marginBottom: 16,
  },
  progressBarBg: {
    width: '100%',
    height: 8,
    backgroundColor: '#333333',
    borderRadius: 4,
    overflow: 'hidden',
    marginBottom: 6,
  },
  progressBarFill: {
    height: '100%',
    backgroundColor: '#E50914',
    borderRadius: 4,
  },
  progressText: {
    fontSize: 12,
    color: '#8E8E93',
    textAlign: 'center',
    fontWeight: '400',
  },
  modalBtnRow: {
    flexDirection: 'row',
    gap: 12,
    width: '100%',
    marginTop: 6,
  },
  modalCancelBtn: {
    flex: 1,
    paddingVertical: 13,
    borderRadius: 14,
    backgroundColor: '#2C2C2E',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalCancelText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '500',
  },
  modalConfirmBtn: {
    flex: 2,
    paddingVertical: 13,
    borderRadius: 14,
    backgroundColor: '#E50914',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalConfirmText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
});
