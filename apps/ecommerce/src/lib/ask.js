import { Alert, Platform } from 'react-native';
import { create } from 'zustand';

/** The question a browser shows, by AskDialog: a phone has its own pop-up for this, a browser none. */
export const useQuestion = create(() => ({ question: null }));

/** Asks before something is thrown away. `yes` is the button that does it. Resolves to true or false. */
export function ask({ title, message, yes, no = 'Keep it' }) {
  return new Promise(resolve => {
    if (Platform.OS === 'web') {
      useQuestion.setState({
        question: {
          title,
          message,
          yes,
          no,
          answer: value => {
            useQuestion.setState({ question: null });
            resolve(value);
          }
        }
      });
      return;
    }
    Alert.alert(title, message, [
      { text: no, style: 'cancel', onPress: () => resolve(false) },
      { text: yes, style: 'destructive', onPress: () => resolve(true) }
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}
